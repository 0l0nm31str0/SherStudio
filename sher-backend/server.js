const express = require("express");
const cors = require("cors");
const solc = require("solc");

const app = express();
app.use(cors());
app.use(express.json());

app.post("/api/compile", (req, res) => {
  const input = req.body.solidity;
  if (!input) return res.status(400).json({ error: "Missing Solidity source" });

  const compilerInput = {
    language: "Solidity",
    sources: { "Contract.sol": { content: input } },
    settings: { outputSelection: { "*": { "*": ["abi", "evm.bytecode"] } } }
  };
  try {
    const output = JSON.parse(solc.compile(JSON.stringify(compilerInput)));
    const errors = output.errors?.filter(e => e.severity === "error");
    if (errors && errors.length) return res.status(400).json({ error: errors.map(e=>e.formattedMessage).join("\n") });

    const contractNames = Object.keys(output.contracts["Contract.sol"]);
    const contractName = contractNames[0];
    const contract = output.contracts["Contract.sol"][contractName];
    res.json({ abi: contract.abi, bytecode: contract.evm.bytecode.object, contractName });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3001;

app.get("/", (req, res) => {
  res.send("Solidity compiler backend is running");
});

app.listen(PORT, () => console.log(`Solidity compiler backend listening on port ${PORT}`));
