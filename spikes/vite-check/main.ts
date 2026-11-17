import { KeyPair, SignatureAlgorithm } from '@biscuit-auth/biscuit-wasm';

const keyPair = new KeyPair(SignatureAlgorithm.Ed25519);
console.log('biscuit-wasm loaded', keyPair !== undefined);
