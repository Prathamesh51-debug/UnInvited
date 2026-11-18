## 2026-11-17: gateway-pinning task 2.2 Lockfile read, write, and stable serialization
- Kiro features: specs (design.md gave the lockfile shape and atomic write steps), steering (tech.md, testing.md conventions), property-based testing (Property 2 round trip).
- PBT catches: none in the code. The first run failed on a test generator that produced `-0`, which JSON text cannot carry (`annotations: {"": -0}`); the generator now normalizes through a JSON round trip.
- Notes: rename is injectable through an optional `deps` argument of `writeLockAtomic`, used to force failures.
