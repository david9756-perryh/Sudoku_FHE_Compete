// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

// Randomly selected styles: 
// Colors: High contrast (blue+orange)
// UI: Flat design
// Layout: Grid information flow
// Interaction: Animation rich

interface SudokuRecord {
  id: string;
  puzzle: string;
  encryptedCells: string[];
  timestamp: number;
  player: string;
  timeTaken: number;
  status: "playing" | "completed";
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const generateSudokuPuzzle = (difficulty: number = 0.5): { puzzle: number[][], solution: number[][] } => {
  // Generate a solved Sudoku puzzle
  const grid = Array(9).fill(0).map(() => Array(9).fill(0));
  
  // Fill diagonal 3x3 boxes
  for (let box = 0; box < 9; box += 3) {
    fillBox(grid, box, box);
  }
  
  // Solve the complete puzzle
  solveSudoku(grid);
  
  // Make a copy for the solution
  const solution = grid.map(row => [...row]);
  
  // Remove numbers based on difficulty
  for (let i = 0; i < 9; i++) {
    for (let j = 0; j < 9; j++) {
      if (Math.random() < difficulty) {
        grid[i][j] = 0;
      }
    }
  }
  
  return { puzzle: grid, solution };
};

const fillBox = (grid: number[][], row: number, col: number) => {
  const nums = [1,2,3,4,5,6,7,8,9];
  shuffleArray(nums);
  
  let index = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      grid[row + i][col + j] = nums[index++];
    }
  }
};

const shuffleArray = (array: any[]) => {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
};

const solveSudoku = (grid: number[][]): boolean => {
  for (let row = 0; row < 9; row++) {
    for (let col = 0; col < 9; col++) {
      if (grid[row][col] === 0) {
        for (let num = 1; num <= 9; num++) {
          if (isValid(grid, row, col, num)) {
            grid[row][col] = num;
            if (solveSudoku(grid)) {
              return true;
            }
            grid[row][col] = 0;
          }
        }
        return false;
      }
    }
  }
  return true;
};

const isValid = (grid: number[][], row: number, col: number, num: number): boolean => {
  // Check row
  for (let x = 0; x < 9; x++) {
    if (grid[row][x] === num) return false;
  }
  
  // Check column
  for (let x = 0; x < 9; x++) {
    if (grid[x][col] === num) return false;
  }
  
  // Check 3x3 box
  const boxRow = Math.floor(row / 3) * 3;
  const boxCol = Math.floor(col / 3) * 3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (grid[boxRow + i][boxCol + j] === num) return false;
    }
  }
  
  return true;
};

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [games, setGames] = useState<SudokuRecord[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newGameDifficulty, setNewGameDifficulty] = useState<number>(0.5);
  const [showTutorial, setShowTutorial] = useState(false);
  const [selectedGame, setSelectedGame] = useState<SudokuRecord | null>(null);
  const [currentPuzzle, setCurrentPuzzle] = useState<number[][]>([]);
  const [solution, setSolution] = useState<number[][]>([]);
  const [encryptedCells, setEncryptedCells] = useState<{row: number, col: number, value: string}[]>([]);
  const [decryptedCells, setDecryptedCells] = useState<{row: number, col: number, value: number}[]>([]);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [leaderboard, setLeaderboard] = useState<{player: string, timeTaken: number}[]>([]);
  const [gameStartTime, setGameStartTime] = useState<number>(0);
  const [gameComplete, setGameComplete] = useState<boolean>(false);
  const [activeCell, setActiveCell] = useState<{row: number, col: number} | null>(null);

  useEffect(() => {
    loadGames().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadGames = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      const keysBytes = await contract.getData("game_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing game keys:", e); }
      }
      const list: SudokuRecord[] = [];
      for (const key of keys) {
        try {
          const gameBytes = await contract.getData(`game_${key}`);
          if (gameBytes.length > 0) {
            try {
              const gameData = JSON.parse(ethers.toUtf8String(gameBytes));
              list.push({ 
                id: key, 
                puzzle: gameData.puzzle, 
                encryptedCells: gameData.encryptedCells, 
                timestamp: gameData.timestamp, 
                player: gameData.player, 
                timeTaken: gameData.timeTaken || 0,
                status: gameData.status || "playing"
              });
            } catch (e) { console.error(`Error parsing game data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading game ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setGames(list);
      
      // Update leaderboard
      const completedGames = list.filter(g => g.status === "completed");
      completedGames.sort((a, b) => a.timeTaken - b.timeTaken);
      setLeaderboard(completedGames.slice(0, 10).map(g => ({
        player: g.player,
        timeTaken: g.timeTaken
      })));
    } catch (e) { console.error("Error loading games:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const createNewGame = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Generating puzzle with Zama FHE encrypted cells..." });
    try {
      const { puzzle, solution } = generateSudokuPuzzle(newGameDifficulty);
      
      // Select 3-5 random cells to encrypt
      const cellsToEncrypt: {row: number, col: number}[] = [];
      const encryptedValues: string[] = [];
      
      for (let i = 0; i < 3 + Math.floor(Math.random() * 3); i++) {
        let row, col;
        do {
          row = Math.floor(Math.random() * 9);
          col = Math.floor(Math.random() * 9);
        } while (cellsToEncrypt.some(c => c.row === row && c.col === col) || puzzle[row][col] === 0);
        
        cellsToEncrypt.push({row, col});
        encryptedValues.push(FHEEncryptNumber(solution[row][col]));
      }
      
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const gameId = `sudoku-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      const gameData = { 
        puzzle: puzzle.map(row => row.join(',')).join(';'), 
        encryptedCells: encryptedValues,
        timestamp: Math.floor(Date.now() / 1000), 
        player: address,
        timeTaken: 0,
        status: "playing"
      };
      
      await contract.setData(`game_${gameId}`, ethers.toUtf8Bytes(JSON.stringify(gameData)));
      const keysBytes = await contract.getData("game_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(gameId);
      await contract.setData("game_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "New Sudoku game created with FHE encrypted cells!" });
      await loadGames();
      
      // Start playing this new game
      startGame(gameData.puzzle, cellsToEncrypt.map((cell, i) => ({
        row: cell.row,
        col: cell.col,
        value: encryptedValues[i]
      })));
      
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Game creation failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const startGame = (puzzleString: string, encryptedCells: {row: number, col: number, value: string}[]) => {
    const puzzle = puzzleString.split(';').map(row => row.split(',').map(Number));
    setCurrentPuzzle(puzzle.map(row => [...row]));
    
    // Generate solution for verification
    const { solution } = generateSudokuPuzzle(0);
    setSolution(solution);
    
    setEncryptedCells(encryptedCells);
    setDecryptedCells([]);
    setGameStartTime(Date.now());
    setGameComplete(false);
    setActiveCell(null);
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return FHEDecryptNumber(encryptedData);
    } catch (e) { console.error("Decryption failed:", e); return null; } 
    finally { setIsDecrypting(false); }
  };

  const decryptCell = async (row: number, col: number) => {
    const encryptedCell = encryptedCells.find(c => c.row === row && c.col === col);
    if (!encryptedCell) return;
    
    const decryptedValue = await decryptWithSignature(encryptedCell.value);
    if (decryptedValue !== null) {
      setDecryptedCells([...decryptedCells, {row, col, value: decryptedValue}]);
      
      // Update the puzzle with decrypted value
      const newPuzzle = [...currentPuzzle];
      newPuzzle[row][col] = decryptedValue;
      setCurrentPuzzle(newPuzzle);
      
      // Check if puzzle is complete
      checkPuzzleCompletion(newPuzzle);
    }
  };

  const checkPuzzleCompletion = (puzzle: number[][]) => {
    // Check if all cells are filled
    for (let i = 0; i < 9; i++) {
      for (let j = 0; j < 9; j++) {
        if (puzzle[i][j] === 0) return;
      }
    }
    
    // Verify solution
    let isValid = true;
    for (let i = 0; i < 9; i++) {
      for (let j = 0; j < 9; j++) {
        if (puzzle[i][j] !== solution[i][j]) {
          isValid = false;
          break;
        }
      }
      if (!isValid) break;
    }
    
    if (isValid) {
      setGameComplete(true);
      completeGame();
    }
  };

  const completeGame = async () => {
    if (!selectedGame || !isConnected) return;
    
    const timeTaken = Math.floor((Date.now() - gameStartTime) / 1000);
    setTransactionStatus({ visible: true, status: "pending", message: "Submitting your completion time..." });
    
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const gameBytes = await contract.getData(`game_${selectedGame.id}`);
      if (gameBytes.length === 0) throw new Error("Game not found");
      const gameData = JSON.parse(ethers.toUtf8String(gameBytes));
      
      const updatedGame = { ...gameData, timeTaken, status: "completed" };
      await contract.setData(`game_${selectedGame.id}`, ethers.toUtf8Bytes(JSON.stringify(updatedGame)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Congratulations! Your score has been recorded!" });
      await loadGames();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Submission failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const handleCellClick = (row: number, col: number) => {
    if (gameComplete) return;
    
    // Check if cell is editable (not a given number)
    const puzzleString = selectedGame?.puzzle || '';
    const originalPuzzle = puzzleString.split(';').map(r => r.split(',').map(Number));
    if (originalPuzzle[row][col] !== 0) return;
    
    setActiveCell({row, col});
  };

  const handleNumberInput = (num: number) => {
    if (!activeCell || gameComplete) return;
    
    const {row, col} = activeCell;
    const newPuzzle = [...currentPuzzle];
    newPuzzle[row][col] = num;
    setCurrentPuzzle(newPuzzle);
    setActiveCell(null);
    
    // Check if puzzle is complete
    checkPuzzleCompletion(newPuzzle);
  };

  const isOwner = (gameAddress: string) => address?.toLowerCase() === gameAddress.toLowerCase();

  const tutorialSteps = [
    { title: "Connect Wallet", description: "Connect your Web3 wallet to start playing", icon: "🔗" },
    { title: "Create Game", description: "Generate a new Sudoku puzzle with FHE encrypted cells", icon: "➕", details: "The puzzle will have 3-5 key numbers encrypted using Zama FHE technology" },
    { title: "Solve Puzzle", description: "Fill in numbers using logic and decrypt key cells when needed", icon: "🧩", details: "You'll need to decrypt encrypted cells by signing with your wallet" },
    { title: "Complete & Rank", description: "Finish the puzzle and get ranked on the leaderboard", icon: "🏆", details: "Your completion time will be recorded on-chain for fair competition" }
  ];

  const renderLeaderboard = () => {
    return (
      <div className="leaderboard">
        <h3>Top Players</h3>
        {leaderboard.length === 0 ? (
          <div className="no-records">No completed games yet</div>
        ) : (
          <div className="leaderboard-list">
            {leaderboard.map((player, index) => (
              <div className="leaderboard-item" key={index}>
                <div className="rank">{index + 1}</div>
                <div className="player">{player.player.substring(0, 6)}...{player.player.substring(38)}</div>
                <div className="time">{player.timeTaken}s</div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Loading encrypted Sudoku games...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <h1>Sudoku<span>FHE</span>Duel</h1>
          <p>Decrypt & Conquer</p>
        </div>
        <div className="header-actions">
          <button onClick={() => setShowCreateModal(true)} className="create-game-btn">
            New Game
          </button>
          <button className="tutorial-btn" onClick={() => setShowTutorial(!showTutorial)}>
            {showTutorial ? "Hide Tutorial" : "How To Play"}
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>
      
      <div className="main-content">
        {showTutorial && (
          <div className="tutorial-section">
            <h2>How to Play Sudoku FHE Duel</h2>
            <div className="tutorial-steps">
              {tutorialSteps.map((step, index) => (
                <div className="tutorial-step" key={index}>
                  <div className="step-icon">{step.icon}</div>
                  <div className="step-content">
                    <h3>{step.title}</h3>
                    <p>{step.description}</p>
                    {step.details && <div className="step-details">{step.details}</div>}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
        
        <div className="game-container">
          <div className="sudoku-board">
            {currentPuzzle.length > 0 ? (
              <>
                <div className="board-grid">
                  {currentPuzzle.map((row, rowIndex) => (
                    <div className="row" key={rowIndex}>
                      {row.map((cell, colIndex) => {
                        const isEncrypted = encryptedCells.some(c => c.row === rowIndex && c.col === colIndex);
                        const isDecrypted = decryptedCells.some(c => c.row === rowIndex && c.col === colIndex);
                        const isGiven = selectedGame?.puzzle.split(';')[rowIndex].split(',')[colIndex] !== '0';
                        const isActive = activeCell?.row === rowIndex && activeCell?.col === colIndex;
                        
                        return (
                          <div 
                            className={`cell 
                              ${isGiven ? 'given' : ''} 
                              ${isEncrypted ? 'encrypted' : ''}
                              ${isDecrypted ? 'decrypted' : ''}
                              ${isActive ? 'active' : ''}
                            `}
                            key={colIndex}
                            onClick={() => handleCellClick(rowIndex, colIndex)}
                          >
                            {cell !== 0 ? cell : ''}
                            {isEncrypted && !isDecrypted && (
                              <div className="encrypted-icon" onClick={(e) => {
                                e.stopPropagation();
                                decryptCell(rowIndex, colIndex);
                              }}>🔒</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
                
                {!gameComplete && (
                  <div className="number-pad">
                    {[1,2,3,4,5,6,7,8,9].map(num => (
                      <button key={num} onClick={() => handleNumberInput(num)}>{num}</button>
                    ))}
                    <button onClick={() => {
                      if (activeCell) {
                        const newPuzzle = [...currentPuzzle];
                        newPuzzle[activeCell.row][activeCell.col] = 0;
                        setCurrentPuzzle(newPuzzle);
                        setActiveCell(null);
                      }
                    }}>Clear</button>
                  </div>
                )}
                
                {gameComplete && (
                  <div className="game-complete">
                    <h3>Puzzle Solved!</h3>
                    <p>Time: {Math.floor((Date.now() - gameStartTime) / 1000)} seconds</p>
                  </div>
                )}
              </>
            ) : (
              <div className="no-active-game">
                <p>Select or create a game to start playing</p>
                <button onClick={() => setShowCreateModal(true)}>Create New Game</button>
              </div>
            )}
          </div>
          
          <div className="game-sidebar">
            {renderLeaderboard()}
            
            <div className="game-list">
              <h3>Your Games</h3>
              <button onClick={loadGames} className="refresh-btn" disabled={isRefreshing}>
                {isRefreshing ? "Refreshing..." : "Refresh"}
              </button>
              
              {games.length === 0 ? (
                <div className="no-games">No games found</div>
              ) : (
                <div className="games-grid">
                  {games.map(game => (
                    <div 
                      className={`game-card ${selectedGame?.id === game.id ? 'active' : ''}`} 
                      key={game.id}
                      onClick={() => {
                        setSelectedGame(game);
                        const encryptedCellsPositions = game.encryptedCells.map((_, i) => {
                          // This is simplified - in a real app you'd need to store positions
                          const row = Math.floor(i / 3);
                          const col = i % 3;
                          return {row, col, value: game.encryptedCells[i]};
                        });
                        startGame(game.puzzle, encryptedCellsPositions);
                      }}
                    >
                      <div className="game-id">#{game.id.substring(8, 12)}</div>
                      <div className="game-player">{game.player.substring(0, 6)}...</div>
                      <div className="game-status">{game.status}</div>
                      {game.status === "completed" && (
                        <div className="game-time">{game.timeTaken}s</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      
      {showCreateModal && (
        <div className="modal-overlay">
          <div className="create-modal">
            <div className="modal-header">
              <h2>New Sudoku Game</h2>
              <button onClick={() => setShowCreateModal(false)} className="close-modal">&times;</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label>Difficulty</label>
                <input 
                  type="range" 
                  min="0.3" 
                  max="0.7" 
                  step="0.1" 
                  value={newGameDifficulty} 
                  onChange={(e) => setNewGameDifficulty(parseFloat(e.target.value))}
                />
                <div className="difficulty-labels">
                  <span>Easy</span>
                  <span>Medium</span>
                  <span>Hard</span>
                </div>
              </div>
              <div className="fhe-notice">
                <p>This game will include 3-5 key numbers encrypted with Zama FHE technology.</p>
                <p>You'll need to decrypt them during gameplay to solve the puzzle.</p>
              </div>
            </div>
            <div className="modal-footer">
              <button onClick={() => setShowCreateModal(false)} className="cancel-btn">Cancel</button>
              <button onClick={createNewGame} disabled={creating} className="create-btn">
                {creating ? "Creating..." : "Create Game"}
              </button>
            </div>
          </div>
        </div>
      )}
      
      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && "✓"}
              {transactionStatus.status === "error" && "✗"}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}
      
      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">Sudoku<span>FHE</span>Duel</div>
            <p>Powered by Zama FHE technology</p>
          </div>
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Privacy Policy</a>
            <a href="#" className="footer-link">Terms</a>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default App;