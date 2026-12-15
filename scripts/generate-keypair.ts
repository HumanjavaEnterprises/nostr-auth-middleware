import { generateKeyPairWithSeed } from 'nostr-nsec-seedphrase';
import { getPublicKeySync } from 'nostr-crypto-utils';

// Generate a fresh keypair using our own seedphrase library
const keyPair = generateKeyPairWithSeed();
const privateKeyHex = keyPair.privateKey;
// Derive the BIP340 x-only (schnorr) public key used by Nostr
const publicKeyHex = getPublicKeySync(privateKeyHex);

console.log('Generated Nostr keypair:');
console.log('------------------------');
console.log('Private key:', privateKeyHex);
console.log('Public key:', publicKeyHex);
console.log('nsec:', keyPair.nsec);
console.log('Seed phrase:', keyPair.seedPhrase);
console.log('\nFor .env file:');
console.log('------------------------');
console.log('SERVER_PRIVATE_KEY=' + privateKeyHex);
console.log('SERVER_PUBLIC_KEY=' + publicKeyHex);
