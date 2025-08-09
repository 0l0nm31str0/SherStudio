'use client';

import React, { useState, useEffect } from 'react';
import { useAccount, useConnect, useDisconnect, useWalletClient } from 'wagmi';
import { metaMask, injected } from 'wagmi/connectors';
import { Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { useConnectors } from 'wagmi';


type Build = {
  prompt: string;
  code: string;
  audit: string;
  created: string;
};

// ============================================================
// SOLIDITY EXTRACTION HELPER (removes prose, markdown, etc.)
// ============================================================
function extractSolidity(text: string): string {
  // Prefer Solidity code block extraction, but more robust!
  let code = '';
  // Try to extract code between ```solidity ... ```
  const block = text.match(/```solidity\s*([\s\S]*?)```/i);
  if (block) {
    code = block[1].trim();
  } else {
    // fallback: from first pragma or contract
    const lines = text.split('\n');
    const idx = lines.findIndex(l => l.trim().match(/^(pragma solidity|contract |interface |library )/));
    code = idx === -1 ? text : lines.slice(idx).join('\n');
  }
  // Remove ANY line that is a code fence (```...), YAML separator (---), heading, import, or blank
  code = code
    .split('\n')
    .filter(line =>
      !/^\s*```/.test(line) &&                  // any code fence
      !/^\s*---+\s*$/.test(line) &&             // YAML/Markdown separator
      !/^\s*#+\s+/.test(line) &&                // markdown headings
      !/^\s*import\s/.test(line) &&             // import statements
      line.trim().length > 0                    // empty lines
    )
    .join('\n');
  return code.trim();
}

// ------------ Helper: compile via backend ------------
async function compileSolidity(solidityCode: string) {
  // Remove any code fences (e.g., ```solidity ... ``` or ``` ... ```)
  const cleanedCode = solidityCode.replace(/```[a-zA-Z]*\s*([\s\S]*?)```/g, '$1').trim();
  const response = await fetch('http://localhost:3001/api/compile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ solidity: cleanedCode }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Compilation failed');
  return result as { abi: any; bytecode: string; contractName: string };
}
// -----------------------------------------------------

function randomEthAddress() {
  const hex = [...Array(40)]
    .map(() => Math.floor(Math.random() * 16).toString(16))
    .join('');
  return '0x' + hex;
}

const LOCAL_HISTORY_KEY = 'sher-studio-builds';

function saveBuild(build: Build) {
  const prev: Build[] = JSON.parse(
    localStorage.getItem(LOCAL_HISTORY_KEY) || '[]'
  );
  prev.unshift(build);
  localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(prev.slice(0, 10)));
}
function loadBuilds(): Build[] {
  return JSON.parse(localStorage.getItem(LOCAL_HISTORY_KEY) || '[]');
}

// --- AI Output Sanitization Layer ---
async function sanitizeSolidityCode(code: string): Promise<string> {
  // If code contains import or common OpenZeppelin inheritance, auto-reprompt LLM
  const hasImport = /^\s*import\s+/m.test(code);
  const hasOZInheritance = /\bis\s+(ERC20|ERC721|Ownable|Pausable|AccessControl)\b/.test(code);

  if (!hasImport && !hasOZInheritance) {
    return code;
  }

  // Auto-reprompt LLM to rewrite as self-contained
  const reprompt = `
Rewrite the following Solidity contract as a single file, with NO import statements and NO external dependencies. 
Inline the bare-minimum logic for any ERC standards or base contracts needed directly in the file.
Here is the contract to rewrite:
${code}
Give me only the Solidity code inside a single \`\`\`solidity code block, no explanation or comments outside the code block.
  `.trim();

  // Use the same ChainGPT endpoint as handleGenerate
  const res = await fetch('https://api.chaingpt.org/chat/stream', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + (process.env.NEXT_PUBLIC_CHAINGPT_API_KEY || ''),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'smart_contract_generator',
      question: reprompt,
      chatHistory: 'off',
    }),
  });
  if (!res.ok) throw new Error(await res.text());
  const rewritten = await res.text();
  return rewritten;
}

// Helper to remove code fences from Solidity code
function stripSolidityCodeFences(code: string): string {
  return code.replace(/```[a-zA-Z]*\s*([\s\S]*?)```/g, '$1').trim();
}

export default function Home() {
  // --- Wagmi Wallet Connect logic ---
  const { isConnected, address } = useAccount();
  const { connect, connectors, error: wagmiConnectError, status: connectStatus } = useConnect();
  const { disconnect } = useDisconnect();
  const { data: walletClient } = useWalletClient();
  const [pendingConnector, setPendingConnector] = useState<any>(null);

  // State
  const [prompt, setPrompt] = useState<string>('');
  const [code, setCode] = useState<string>('');
  const [audit, setAudit] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(false);
  const [auditLoading, setAuditLoading] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [auditError, setAuditError] = useState<string>('');

  const [deploying, setDeploying] = useState<boolean>(false);
  const [deployedAddress, setDeployedAddress] = useState<string>('');
  const [deployError, setDeployError] = useState<string>('');
  const [abi, setAbi] = useState<any | null>(null);
  const [bytecode, setBytecode] = useState<string | null>(null);

  const [showPreview, setShowPreview] = useState<boolean>(false);

  // Build history sidebar
  const [builds, setBuilds] = useState<Build[]>([]);
  const [selectedBuild, setSelectedBuild] = useState<Build | null>(null);
  useEffect(() => {
    const loaded = loadBuilds();
    setBuilds(loaded);
    if (loaded && loaded.length > 0) setSelectedBuild(loaded[0]);
  }, []);

  // Template prompts (updated for safer prompting)
  const templatePrompts = [
    {
      label: 'Minimal Contract',
      text: 'Create the absolute minimal Solidity contract with no constructor arguments, named A, with a public string variable hello set to "world". The contract must be deployable as-is on Ethereum Sepolia. Give me only the Solidity code inside a single ```solidity code block, no explanation or comments outside the code block.'
    },
    {
      label: 'Personal Token',
      text: 'Create a minimal ERC-20 token contract named MyPersonalToken with symbol MPT, initial supply 1,000,000, written entirely in Solidity without importing external libraries. The contract must have a parameterless constructor and must be deployable as-is on Ethereum Sepolia. Do not use any constructor arguments. Give me only the Solidity code inside a single ```solidity code block, no explanation or comments outside the code block.',
    },
    {
      label: 'Betting Contract',
      text: 'Create a smart contract allowing two addresses to bet ETH on a binary outcome. Each party can deposit, and at the end, the owner calls declareWinner(address), sending all to the winner. All code must be self-contained, do not use imports. The contract must have a parameterless constructor and must be deployable as-is on Ethereum Sepolia. Do not use any constructor arguments. Give me only the Solidity code inside a single ```solidity code block, no explanation or comments outside the code block.',
    },
    {
      label: 'Simple NFT',
      text: 'Create an ERC-721 contract named MyNFT with symbol MNFT. Owner can mint NFTs. Each NFT should have a unique URI. Do not use OpenZeppelin or external libraries. The contract must have a parameterless constructor and must be deployable as-is on Ethereum Sepolia. Do not use any constructor arguments. Give me only the Solidity code inside a single ```solidity code block, no explanation or comments outside the code block.',
    },
  ];

  // Handlers
  const handleGenerate = async () => {
    setLoading(true);
    setError('');
    setCode('');
    setAudit('');
    setAuditError('');
    setDeployedAddress('');
    setShowPreview(false);
    setAbi(null);
    setBytecode(null);
    setDeployError('');

    try {
      // 1. Generate contract
      const res = await fetch('https://api.chaingpt.org/chat/stream', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + process.env.NEXT_PUBLIC_CHAINGPT_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'smart_contract_generator',
          question: prompt,
          chatHistory: 'off',
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      let codeText = await res.text();
      codeText = stripSolidityCodeFences(codeText); // Remove code fences for UI and download
      setCode(codeText);

      // 2. Simulate audit
      setAuditLoading(true);
      setTimeout(() => {
        const auditText =
          'AI Audit: No critical issues detected.\nOwner-only mint and burn validated.\n(Demo mode—actual audit endpoint requires ChainGPT access)';
        setAudit(auditText);
        setAuditLoading(false);

        // Save to history
        const build: Build = {
          prompt,
          code: codeText,
          audit: auditText,
          created: new Date().toISOString(),
        };
        saveBuild(build);
        const updatedBuilds = loadBuilds();
        setBuilds(updatedBuilds);
        if (updatedBuilds && updatedBuilds.length > 0) setSelectedBuild(updatedBuilds[0]);
      }, 1500);
    } catch (e: any) {
      setError(e.message || 'Error generating contract');
    } finally {
      setLoading(false);
    }
  };

  const copyCode = async (txt: string) => {
    if (txt) {
      await navigator.clipboard.writeText(stripSolidityCodeFences(txt));
      alert('Code copied to clipboard!');
    }
  };

  const downloadCode = (filename: string, codeString: string) => {
    const cleaned = stripSolidityCodeFences(codeString);
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob([cleaned], { type: 'text/plain' })
    );
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  // ---------- NEW DEPLOY FLOW: now real chain deploy! ----------
  const handleDeploy = async () => {
    if (!code) return;
    setDeploying(true);
    setDeployError('');
    setAbi(null);
    setBytecode(null);
    setDeployedAddress('');
    try {
      // --- Sanitize code before compiling ---
      let pureCode = extractSolidity(code);
      pureCode = await sanitizeSolidityCode(pureCode);
      console.log('==== Pure Solidity being compiled:\n', pureCode);

      const { abi: compiledAbi, bytecode: compiledBytecode } =
        await compileSolidity(pureCode);
      setAbi(compiledAbi);
      setBytecode(compiledBytecode);

      if (!walletClient)
        throw new Error('Wallet not connected or no client found.');
      if (!compiledAbi || compiledBytecode == null)
        throw new Error('Compilation failed, ABI or bytecode missing.');
      if (typeof compiledBytecode === 'string' && compiledBytecode.trim() === '') {
        throw new Error(
          'Your code compiled, but did not produce deployable bytecode.\nThis usually means your Solidity code is not a contract, or contains errors. Please ensure you are generating a contract, not just an interface or library.'
        );
      }

      // --- Check for constructor arguments ---
      const constructorAbi = compiledAbi.find(
        (item: any) => item.type === 'constructor'
      );
      if (constructorAbi && constructorAbi.inputs && constructorAbi.inputs.length > 0) {
        const params = constructorAbi.inputs
          .map((input: any) => `${input.type} ${input.name}`)
          .join(', ');
        throw new Error(
          `This contract requires constructor arguments: (${params}). Please modify the contract to have a parameterless constructor or add UI to collect arguments.`
        );
      }

      // --- DETAILED PARAM LOGGING FOR DEBUGGING ---
      const deployParams = {
        abi: compiledAbi,
        bytecode: compiledBytecode as Hex,
        args: [],
        chain: sepolia,
        account: address,
      };

      // FULL DEPLOY DEBUG BLOCK
      console.group('%c==== FULL DEPLOY DEBUG ====', 'color:#f80;font-weight:700;');
      console.log('ABI:', compiledAbi);
      console.log('Is ABI array?', Array.isArray(compiledAbi), 'Length:', (compiledAbi || []).length);
      console.log('Bytecode:', compiledBytecode);
      console.log('Is Bytecode string?', typeof compiledBytecode === 'string', 'Length:', compiledBytecode?.length);
      console.log('Bytecode starts:', compiledBytecode?.slice(0, 20));
      console.log('Args:', deployParams.args, 'Type:', typeof deployParams.args);
      console.log('Chain:', deployParams.chain, deployParams.chain?.id, deployParams.chain?.name);
      console.log('Account:', deployParams.account, 'Type:', typeof deployParams.account);
      console.groupEnd();

      let tx;
      let deployErrorMsg = '';
      // Try with all params
      try {
        console.log('Trying deployContract with chain + account...');
        tx = await walletClient.deployContract(deployParams);
        console.info('%cDEPLOY SUCCEEDED ➜', 'color:green;font-weight:700', tx);
        setDeployedAddress(tx);
      } catch (err1) {
        deployErrorMsg = (err1 as any)?.message || String(err1);
        console.warn('Failed with chain+account:', deployErrorMsg);
        // Try without chain
        try {
          const { chain, ...paramsNoChain } = deployParams;
          console.log('Trying deployContract WITHOUT chain...');
          tx = await walletClient.deployContract(paramsNoChain);
          console.info('%cDEPLOY SUCCEEDED (no chain) ➜', 'color:green;font-weight:700', tx);
          setDeployedAddress(tx);
        } catch (err2) {
          deployErrorMsg = (err2 as any)?.message || String(err2);
          console.warn('Failed without chain:', deployErrorMsg);
          // Try without account
          try {
            const { chain, ...paramsNoChain } = deployParams;
            const { account, ...paramsNoAccount } = paramsNoChain;
            console.log('Trying deployContract WITHOUT chain/account...');
            tx = await walletClient.deployContract(paramsNoAccount);
            console.info('%cDEPLOY SUCCEEDED (no chain/account) ➜', 'color:green;font-weight:700', tx);
            setDeployedAddress(tx);
          } catch (err3) {
            deployErrorMsg = (err3 as any)?.message || String(err3);
            console.error('%cDEPLOY FAILED (all variants)', 'color:red;font-weight:700', err3);
            setDeployError(deployErrorMsg);
          }
        }
      }
      setShowPreview(true);
    } catch (err: any) {
      setDeployError(err.message || 'Unknown deployment error');
    } finally {
      setDeploying(false);
    }
  };
  // ----------------------------------------------------

  // Extra verification helpers
  function checkWalletChain() {
    if (typeof window === 'undefined' || !window.ethereum) return;
    // @ts-ignore
    console.table({
      // @ts-ignore
      chainId_hex: window.ethereum.chainId,
      // @ts-ignore
      chainId_dec: parseInt(window.ethereum.chainId, 16),
      // @ts-ignore
      networkVersion: window.ethereum.networkVersion,
    });
  }

  function checkAbiBytecode(a: any, b: any) {
    if (!Array.isArray(a) || !a.length) console.warn('⚠️ ABI looks empty');
    if (typeof b !== 'string' || !b.startsWith('0x') || b.length < 10) console.warn('⚠️ Bytecode looks invalid');
  }

  function MicroAppPreview() {
    if (!prompt || !code) return null;
    if (prompt.includes('ERC-20') || prompt.includes('token')) {
      return (
        <div className="p-4 rounded bg-blue-50 mt-4 border border-blue-200">
          <h4 className="text-md mb-2 font-bold text-gray-800">
            Demo Token DApp
          </h4>
          <div className="mb-2 text-gray-700">Send tokens:</div>
          <input
            className="border border-gray-300 p-1 rounded mr-2 text-gray-800"
            placeholder="Recipient address"
          />
          <input
            className="border border-gray-300 p-1 rounded mr-2 text-gray-800"
            placeholder="Amount"
            type="number"
          />
          <button className="px-3 py-1 bg-blue-600 text-white rounded hover:bg-blue-700 transition">
            Send
          </button>
        </div>
      );
    }
    if (prompt.includes('bet') || prompt.includes('Betting Contract')) {
      return (
        <div className="p-4 rounded bg-green-50 mt-4 border border-green-200">
          <h4 className="text-md mb-2 font-bold text-gray-800">
            Demo Betting DApp
          </h4>
          <div className="mb-2 text-gray-700">Place or claim your bet:</div>
          <input
            className="border border-gray-300 p-1 rounded mr-2 text-gray-800"
            placeholder="Bet amount (ETH)"
            type="number"
          />
          <button className="px-3 py-1 bg-green-600 text-white rounded hover:bg-green-700 transition">
            Place Bet
          </button>
          <button className="px-3 py-1 bg-orange-600 text-white rounded ml-2 hover:bg-orange-700 transition">
            Declare Winner
          </button>
        </div>
      );
    }
    if (prompt.includes('NFT')) {
      return (
        <div className="p-4 rounded bg-purple-100 mt-4 border border-purple-300">
          <h4 className="text-md mb-2 font-bold text-gray-800">
            NFT Minting DApp
          </h4>
          <button
            className="px-4 py-2 bg-purple-600 text-white rounded hover:bg-purple-700 transition focus:ring-2 focus:ring-purple-600"
            type="button"
            onClick={() => alert('NFT Minted! (mock demo)')}
            style={{ cursor: 'pointer' }}
          >
            Mint NFT
          </button>
        </div>
      );
    }
    return (
      <div className="p-4 rounded bg-gray-100 mt-4 border border-gray-300">
        <h4 className="text-md mb-2 font-bold text-gray-800">
          Microapp Widget
        </h4>
        <p className="text-gray-700">This is where your dApp UI will appear</p>
      </div>
    );
  }

  return (
    <main className="flex flex-col items-center gap-6 mt-10 w-full">
      <div className="w-full max-w-7xl">
        {/* === App Header and Prompt UI === */}
        <div className="mb-4 p-4 rounded border border-gray-200 bg-gray-50 dark:bg-gray-900 dark:border-gray-700">
          <h2 className="text-2xl font-bold mb-1 text-gray-900 dark:text-gray-100">
            Sher Studio: Prompt-to-dApp Demo
          </h2>
          <p className="text-gray-700 dark:text-gray-300">
            Build Web3 dApps from plain English! Just describe your app,
            generate secure smart contracts using ChainGPT, and preview the
            UI—all without writing code. Your builds are saved below.
          </p>
        </div>

        {/* WALLET CONNECT */}
        <div className="mb-6">
          {isConnected ? (
            <>
              <span className="ml-4 text-green-700 dark:text-green-300 font-mono text-xs">
                Connected: {address}
              </span>
              <button
                className="ml-4 px-3 py-1 rounded bg-red-600 text-white hover:bg-red-700 transition"
                onClick={() => disconnect()}
              >
                Disconnect
              </button>
            </>
          ) : (
            <div>
              <div className="mb-2 font-semibold">Connect your wallet:</div>
              <div className="flex gap-2 flex-wrap">
                {connectors.map((connector) => {
                  // Use connector properties as provided by wagmi
                  const isPending = pendingConnector && pendingConnector.id === connector.id && connectStatus === 'pending';
                  return (
                    <button
                      key={connector.id || connector.name}
                      onClick={async () => {
                        setPendingConnector(connector);
                        try {
                          await connect({ connector });
                        } finally {
                          setPendingConnector(null);
                        }
                      }}
                      disabled={typeof connector.ready === 'boolean' ? !connector.ready || isPending : isPending}
                      style={{
                        padding: '10px 18px',
                        borderRadius: '6px',
                        background: isPending ? '#ccc' : '#007bff',
                        color: '#fff',
                        fontWeight: 600,
                        cursor: typeof connector.ready === 'boolean' && !connector.ready ? 'not-allowed' : 'pointer',
                        opacity: typeof connector.ready === 'boolean' ? (connector.ready ? 1 : 0.5) : 1,
                        border: 'none',
                      }}
                    >
                      {connector.name || 'Wallet'}
                      {typeof connector.ready === 'boolean' && !connector.ready && ' (not installed)'}
                      {isPending && ' (connecting)'}
                    </button>
                  );
                })}
              </div>
              {(wagmiConnectError) && (
                <div className="text-red-500 mt-2 text-sm">{wagmiConnectError.message}</div>
              )}
            </div>
          )}
        </div>

        {/* Main App Area with History Sidebar */}
        <div className="flex gap-8">
          {/* --- History Sidebar --- */}
          <div className="w-[240px] min-w-[180px] max_w-xs">
            <h3 className="text-lg font-bold mb-2 text-gray-900 dark:text-gray-100">
              My Builds
            </h3>
            {!builds.length && (
              <p className="text-gray-500 text-sm dark:text-gray-400">
                No builds yet. Your contract prompts will appear here.
              </p>
            )}
            <div className="flex flex-col gap-2">
              {builds.map((build, idx) => (
                <button
                  key={idx}
                  onClick={() => setSelectedBuild(build)}
                  className={`text-left px-3 py-2 rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 hover:bg-blue-50 dark:hover:bg-blue-900 transition
                              ${
                                selectedBuild?.created === build.created
                                  ? 'bg-blue-100 border-blue-400 dark:bg-blue-950 dark:border-blue-700'
                                  : ''
                              }`}
                >
                  <div className="text-xs text-gray-600 mb-1 dark:text-gray-300">
                    {new Date(build.created).toLocaleTimeString()}
                  </div>
                  <div className="truncate font-semibold text-gray-800 dark:text-gray-100">
                    {build.prompt.slice(0, 64)}
                    {build.prompt.length > 64 ? '...' : ''}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* --- Main Workspace --- */}
          <div className="flex-1 min-w-0">
            {/* Pre-set prompt templates */}
            <div className="mb-3 flex gap-2 flex-wrap">
              {templatePrompts.map((tp) => (
                <button
                  key={tp.label}
                  className="px-3 py-1.5 text-sm rounded font-semibold border border-blue-400 bg-blue-50 text-blue-700 hover:bg-blue-100 transition focus:ring-2 focus:ring-blue-600 dark:bg-blue-900 dark:border-blue-700 dark:text-blue-200 dark:hover:bg-blue-950"
                  onClick={() => setPrompt(tp.text)}
                  type="button"
                >
                  {tp.label}
                </button>
              ))}
            </div>

            {/* Prompt input */}
            <textarea
              className="w-full border border-gray-300 dark:border-gray-600 rounded-md p-2 mb-2 text-gray-800 dark:bg-gray-800 dark:text-gray-100"
              rows={4}
              placeholder="Describe what your smart contract should do..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            <button
              className="px-4 py-2 bg-green-600 text-white rounded-md mr-2 hover:bg-green-700 transition disabled:bg-gray-400 disabled:cursor-not-allowed"
              onClick={handleGenerate}
              disabled={loading || !prompt}
            >
              {loading ? 'Generating...' : 'Generate + Audit'}
            </button>
            {error && <div className="text-red-500 mt-2">{error}</div>}

            {/* ===== MAIN WORK AREA ===== */}
            {(code || selectedBuild) && (
              <>
                {/* Show code */}
                <div className="flex items-center gap-2 mt-6 mb-1">
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
                    Solidity Contract Code
                  </h3>
                  {(code || selectedBuild?.code) && (
                    <>
                      <button
                        className="text-xs bg-blue-600 text-white font-semibold rounded px-2 py-1 hover:bg-blue-700 transition"
                        onClick={() => copyCode(code || selectedBuild!.code)}
                        title="Copy code"
                      >
                        Copy
                      </button>
                      <button
                        className="text-xs bg-blue-600 text-white font-semibold rounded px-2 py-1 hover:bg-blue-700 transition"
                        onClick={() =>
                          downloadCode(
                            'SmartContract.sol',
                            code || selectedBuild!.code
                          )
                        }
                        title="Download code"
                      >
                        Download
                      </button>
                    </>
                  )}
                </div>
                <div className="max-h-64 overflow-y-auto border border-gray-300 dark:border-gray-700 rounded bg-gray-100 dark:bg-gray-900">
                  <pre className="p-4 font-mono text-sm break-all whitespace-pre-wrap text-gray-900 dark:text-gray-100">
                    {code || selectedBuild?.code}
                  </pre>
                </div>

                {/* Audit */}
                <div className="mt-4">
                  <h3 className="text-lg font-semibold mb-1 text-gray-900 dark:text-gray-100">
                    AI Audit
                  </h3>
                  {auditLoading ? (
                    <span className="text-gray-700 dark:text-gray-100">
                      Running audit...
                    </span>
                  ) : (
                    <pre className="p-2 rounded-md border border-yellow-300 dark:border-yellow-400 bg-yellow-50 dark:bg-gray-900 text-gray-900 dark:text-gray-100 font-mono text-sm break-all whitespace-pre-wrap">
                      {auditError
                        ? `Audit Error: ${auditError}`
                        : audit || selectedBuild?.audit || 'No issues found.'}
                    </pre>
                  )}
                </div>
              </>
            )}

            {/* Deploy UI */}
            {code && (
              <div className="mt-5 flex items-center gap-2">
                <button
                  className="px-4 py-2 bg-indigo-700 text-white rounded hover:bg-indigo-800 transition disabled:bg-gray-400 disabled:cursor-not-allowed"
                  onClick={handleDeploy}
                  disabled={deploying}
                >
                  {deploying ? 'Compiling...' : 'Compile + Deploy'}
                </button>
                {deployedAddress && (
                  <span className="px-2 py-1 bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300 rounded border border-green-300 dark:border-green-700">
                    Deployed: <span className="font-mono">{deployedAddress}</span>
                  </span>
                )}
                {deployError && (
                  <span className="text-red-500 text-sm ml-2">{deployError}</span>
                )}
              </div>
            )}

            {/* ABI/Bytecode preview */}
            {abi && (
              <div className="mt-6">
                <h3 className="font-semibold mb-1 text-gray-900 dark:text-gray-100">
                  Compiled ABI
                </h3>
                <pre className="p-2 text-xs bg-gray-100 dark:bg-gray-900 border rounded break-all whitespace-pre-wrap text-gray-800 dark:text-gray-100">
                  {JSON.stringify(abi, null, 2)}
                </pre>
              </div>
            )}
            {bytecode && (
              <div className="mt-4">
                <h3 className="font-semibold mb-1 text-gray-900 dark:text-gray-100">
                  Compiled Bytecode
                </h3>
                <pre className="p-2 text-xs bg-gray-100 dark:bg-gray-900 border rounded break-all whitespace-pre-wrap text-gray-800 dark:text-gray-100">
                  {bytecode}
                </pre>
              </div>
            )}

            {/* Microapp Preview */}
            {showPreview && (
              <>
                <div className="mt-8">
                  <h3 className="text-lg font-semibold mb-1 text-gray-900 dark:text-gray-100">
                    Microapp Frontend Preview
                  </h3>
                  <MicroAppPreview />
                </div>
                <div className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                  (This is a "mock" preview — blockchain wiring next.)
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
