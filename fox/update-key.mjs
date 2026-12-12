// The public half of the release signing key (Ed25519, SPKI DER in base64). Every automatic update of
// the public edition must carry a signature this key accepts (see release-update.mjs); the private half
// lives only in the release workflow's secret SQUELCH_UPDATE_SIGNING_KEY and an offline backup.
// Changing this line is a key rotation: see "Update signing key" in RELEASING.md before touching it.
export const UPDATE_PUBLIC_KEY = "MCowBQYDK2VwAyEAkomM6OiKKw6pJBinUvT3DzSfMKmHJTn/LAGl4qhpnP4=";
