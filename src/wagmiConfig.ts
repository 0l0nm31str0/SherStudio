import { createConfig } from 'wagmi';
import { sepolia, mainnet } from 'viem/chains';
import { http, createPublicClient } from 'viem';
import { metaMask } from 'wagmi/connectors';

const config = createConfig({
  chains: [sepolia, mainnet],
  connectors: [metaMask()],
  client({ chain }) {
    return createPublicClient({
      chain,
      transport: http(),
    });
  },
});

export default config;
