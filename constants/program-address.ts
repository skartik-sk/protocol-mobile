import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token"
import { PublicKey } from "@solana/web3.js"

/**
 * On-chain program addresses — must stay in sync with the Rust sources in
 * the protocol-contracts repo (each program's `ID` const and its keypair).
 *
 * vault:      programs/vault/src/lib.rs
 * escrow:     programs/escrow/src/lib.rs
 * amm:        programs/amm/src/lib.rs
 * flash-loan: programs/flash-loan/src/lib.rs
 */
export class ProgramAddress {
  static Vault = new PublicKey("9dweYiSFqQfkaHUKP1wgFixH8FHSjvs6yrkfRqK4Hhi")
  static Escrow = new PublicKey("83w8xSD3x8XSUdhZMbxDHobbjqpJSLqGDPn2UFtksdPy")
  static Amm = new PublicKey("FhyHNShbzZiAx3AENWsjjtmJYfnfgiFggoj5xWDoez5G")
  static FlashLoan = new PublicKey("3hnBhQ8NcPBa8YwPuD42edV7Ndmj9PWjbidX6GVUHsmV")
}

export { ASSOCIATED_TOKEN_PROGRAM_ID, PublicKey, TOKEN_PROGRAM_ID }
