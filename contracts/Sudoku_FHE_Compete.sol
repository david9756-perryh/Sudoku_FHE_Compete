pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract SudokuFHECompete is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    error NotOwner();
    error NotProvider();
    error Paused();
    error BatchClosed();
    error BatchNotClosed();
    error CooldownActive();
    error InvalidBatchId();
    error InvalidRequest();
    error ReplayAttempt();
    error StaleWrite();
    error InvalidState();

    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event Paused();
    event Unpaused();
    event CooldownUpdated(uint256 newCooldown);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event Submission(
        address indexed player,
        uint256 indexed batchId,
        bytes32[] encryptedMoves
    );
    event DecryptionRequested(
        uint256 indexed requestId,
        uint256 indexed batchId
    );
    event DecryptionComplete(
        uint256 indexed requestId,
        uint256 indexed batchId,
        uint256 solutionHash
    );

    bool public paused;
    uint256 public constant MIN_INTERVAL = 5 seconds;
    mapping(address => uint256) public lastActionAt;
    mapping(address => bool) public isProvider;
    mapping(uint256 => Batch) public batches;
    mapping(uint256 => DecryptionContext) public decryptionContexts;
    uint256 public currentBatchId;
    uint256 public cooldownSeconds = 30;

    struct EncryptedMove {
        euint32 row;
        euint32 col;
        euint32 value;
    }

    struct Batch {
        bool isActive;
        uint256 version;
        euint32 solutionHashAccumulator;
        mapping(address => EncryptedMove) playerMoves;
        address[] players;
    }

    struct DecryptionContext {
        uint256 batchId;
        uint256 version;
        bytes32 stateHash;
        bool processed;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier checkCooldown() {
        if (block.timestamp < lastActionAt[msg.sender] + cooldownSeconds) {
            revert CooldownActive();
        }
        lastActionAt[msg.sender] = block.timestamp;
        _;
    }

    function initialize() external onlyOwner {
        _openNewBatch();
    }

    function pause() external onlyOwner {
        paused = true;
        emit Paused();
    }

    function unpause() external onlyOwner {
        paused = false;
        emit Unpaused();
    }

    function setCooldown(uint256 newCooldown) external onlyOwner {
        require(newCooldown >= MIN_INTERVAL, "Cooldown too short");
        cooldownSeconds = newCooldown;
        emit CooldownUpdated(newCooldown);
    }

    function addProvider(address provider) external onlyOwner {
        isProvider[provider] = true;
        emit ProviderAdded(provider);
    }

    function removeProvider(address provider) external onlyOwner {
        isProvider[provider] = false;
        emit ProviderRemoved(provider);
    }

    function openNewBatch() external onlyOwner {
        _openNewBatch();
    }

    function closeBatch(uint256 batchId) external onlyOwner {
        Batch storage batch = batches[batchId];
        if (!batch.isActive) revert BatchClosed();
        batch.isActive = false;
        emit BatchClosed(batchId);
    }

    function submitEncryptedMove(
        uint256 batchId,
        euint32 encryptedRow,
        euint32 encryptedCol,
        euint32 encryptedValue
    ) external onlyProvider whenNotPaused checkCooldown {
        Batch storage batch = batches[batchId];
        if (!batch.isActive) revert BatchClosed();

        _requireInitialized(encryptedRow, "encryptedRow");
        _requireInitialized(encryptedCol, "encryptedCol");
        _requireInitialized(encryptedValue, "encryptedValue");

        EncryptedMove memory move = EncryptedMove({
            row: encryptedRow,
            col: encryptedCol,
            value: encryptedValue
        });

        batch.playerMoves[msg.sender] = move;
        batch.players.push(msg.sender);

        bytes32[] memory cts = new bytes32[](3);
        cts[0] = FHE.toBytes32(encryptedRow);
        cts[1] = FHE.toBytes32(encryptedCol);
        cts[2] = FHE.toBytes32(encryptedValue);

        emit Submission(msg.sender, batchId, cts);
    }

    function requestBatchSolutionDecryption(uint256 batchId)
        external
        onlyProvider
        whenNotPaused
        checkCooldown
        returns (uint256)
    {
        Batch storage batch = batches[batchId];
        if (batch.isActive) revert BatchNotClosed();

        euint32 memory solutionHashAccumulator = batch.solutionHashAccumulator;
        if (!FHE.isInitialized(solutionHashAccumulator)) {
            revert InvalidState();
        }

        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(solutionHashAccumulator);

        bytes32 stateHash = _hashCiphertexts(cts);
        uint256 requestId = FHE.requestDecryption(
            cts,
            this.handleSolutionDecryption.selector
        );

        decryptionContexts[requestId] = DecryptionContext({
            batchId: batchId,
            version: batch.version,
            stateHash: stateHash,
            processed: false
        });

        emit DecryptionRequested(requestId, batchId);
        return requestId;
    }

    function handleSolutionDecryption(
        uint256 requestId,
        bytes memory cleartexts,
        bytes memory proof
    ) public {
        DecryptionContext storage context = decryptionContexts[requestId];
        if (context.processed) revert ReplayAttempt();
        if (context.batchId == 0) revert InvalidRequest();

        Batch storage batch = batches[context.batchId];
        if (batch.version != context.version) revert StaleWrite();

        bytes32[] memory cts = new bytes32[](1);
        cts[0] = FHE.toBytes32(batch.solutionHashAccumulator);

        bytes32 currHash = _hashCiphertexts(cts);
        if (currHash != context.stateHash) {
            revert InvalidState();
        }

        FHE.checkSignatures(requestId, cleartexts, proof);

        uint256 solutionHash = abi.decode(cleartexts, (uint256));
        context.processed = true;

        emit DecryptionComplete(requestId, context.batchId, solutionHash);
    }

    function _openNewBatch() internal {
        currentBatchId++;
        Batch storage newBatch = batches[currentBatchId];
        newBatch.isActive = true;
        newBatch.version = 1;
        newBatch.solutionHashAccumulator = FHE.asEuint32(0);
        emit BatchOpened(currentBatchId);
    }

    function _hashCiphertexts(bytes32[] memory cts)
        internal
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 x) internal view returns (euint32) {
        if (!FHE.isInitialized(x)) {
            return FHE.asEuint32(0);
        }
        return x;
    }

    function _requireInitialized(euint32 x, string memory tag) internal pure {
        if (!FHE.isInitialized(x)) {
            revert InvalidState();
        }
    }

    function _updateSolutionHashAccumulator(
        uint256 batchId,
        euint32 encryptedRow,
        euint32 encryptedCol,
        euint32 encryptedValue
    ) internal {
        Batch storage batch = batches[batchId];
        euint32 memory currentAcc = batch.solutionHashAccumulator;
        currentAcc = _initIfNeeded(currentAcc);

        euint32 memory rowHash = FHE.mul(encryptedRow, FHE.asEuint32(31));
        euint32 memory colHash = FHE.mul(encryptedCol, FHE.asEuint32(37));
        euint32 memory valHash = FHE.mul(encryptedValue, FHE.asEuint32(41));

        euint32 memory moveHash = FHE.add(rowHash, colHash);
        moveHash = FHE.add(moveHash, valHash);
        batch.solutionHashAccumulator = FHE.add(currentAcc, moveHash);
        batch.version++;
    }
}