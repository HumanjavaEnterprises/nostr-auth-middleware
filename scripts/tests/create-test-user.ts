import { generateKeyPairWithSeed, hexToNpub } from 'nostr-nsec-seedphrase';
import { getPublicKeySync } from 'nostr-crypto-utils';

function createTestUser() {
  // Generate a new keypair using our own seedphrase library
  const keyPair = generateKeyPairWithSeed();
  const sk = keyPair.privateKey;
  // Derive the BIP340 x-only (schnorr) public key used by Nostr
  const pk = getPublicKeySync(sk);

  // Bech32-encoded formats
  const nsec = keyPair.nsec;
  const npub = hexToNpub(pk);

  console.log('\nGenerated test user credentials:');
  console.log('--------------------------------');
  console.log('Public Key (npub):', npub);
  console.log('Private Key (nsec):', nsec);
  console.log('--------------------------------\n');

  return { sk, pk, nsec, npub };
}

createTestUser();
