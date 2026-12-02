# Non-goals and limitations

- No information-flow control. An allowed read can still leak data through the agent, because UnInvited checks which calls are made, not where the results go.
- Remote code fetched at runtime is not pinned. A server can change its behavior without changing its tool definition, and the fingerprint only covers the definition.
- `shell` is not protected. The write hook guards Kiro's `write` tool only, and a shell command can write any file the hook would block.
- The invitation token is visible in argv and in the environment to the local process owner.
- Argument rules cover ASCII case only and top-level string arguments only (see [Narrowing rules](usage.md#narrowing-rules)). Call budgets and revocation are local files with no cross-machine coordination. A crash between counter updates can leave a call counted that did not run. Events show what happened, not who the caller was.
- In local mode, remote upstream URLs get a scheme, userinfo, and loopback-http check only, not a private-address blocklist. Hosted mode adds the stricter filter described in [Hosted mode](hosted.md).
- The dashboard runs scripted agents in a sandbox, not real agents.
- The response guards are partial controls. Results are now modified: Unicode tag characters are removed and, in the default `images` mode, image links are replaced. Taint tracking misses reads made outside MCP, the secret guard misses encoded or split secrets, and links the model writes itself are not covered. See [Response guards](response-guards.md) and [Where it fits](where-it-fits.md).
- UnInvited is not a sandbox or container runtime, still does not judge prompts or model output for prompt injection, and proxies tool traffic only (no resources, prompts, sampling, or elicitation). It is not an identity provider: hosted workspaces are identified by a bearer key, with no accounts.
