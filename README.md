# UnInvited

UnInvited is an MCP security gateway that blocks a tool call if the tool has changed since you approved it, or if the caller's invitation (a capability token that agents can narrow but never widen) doesn't cover the call.

In folklore, a vampire can't enter your home unless you invite it, and it can only go where the invitation allows. Your AI agents should work the same way.

## Status

- Day 1 sets up the project foundation: the pnpm workspace, the `@uninvited/core` package, CI, Kiro steering files and hooks, and throwaway spikes that try out Biscuit capability tokens and the MCP TypeScript SDK.
- The spikes confirmed Biscuit (`@biscuit-auth/biscuit-wasm` 0.6.0) and the MCP TypeScript SDK v2 (2.4.0) work on this stack.
- Not functional yet. The gateway itself comes in later tasks.
- Requires Node 24.11.1 or later and pnpm 10.34.9. Corepack provides that pnpm version through the `packageManager` field in `package.json`.

## Kiro

This project is built with [Kiro](https://kiro.dev) for the Kiroween 2026 hackathon. The `.kiro/` folder holds its specs, steering files, and hooks.

## License

MIT. See [LICENSE](LICENSE).
