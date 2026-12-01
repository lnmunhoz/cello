// Certificates for TLS tests, generated once with openssl and valid for a hundred years: a root, an
// intermediate it signed, a leaf for 127.0.0.1 and localhost the intermediate signed (with its key), and
// another root with the same subject as the first but its own key. And a root of its own with a leaf for the same
// names that's only for client authentication (its extended key usage), which no board may serve. And a
// self-signed server certificate for those names that isn't a CA, which no one may pin as a root. And a root
// with a server leaf that names localhost only as its subject CN, no subject alt name, which browsers ignore.
import * as fs from "node:fs"
import * as path from "node:path"

const read = (name: string) => fs.readFileSync(path.join(import.meta.dirname, "../../test/fixtures/tls", name), "utf8")

export const TEST_ROOT = read("root.pem")
export const TEST_OTHER_ROOT = read("other-root.pem")
export const TEST_INTERMEDIATE = read("intermediate.pem")
export const TEST_LEAF = read("leaf.pem")
export const TEST_LEAF_KEY = read("leaf.key")
export const TEST_CLIENT_ROOT = read("client-root.pem")
export const TEST_CLIENT_LEAF = read("client-leaf.pem")
export const TEST_SELF_SIGNED_LEAF = read("self-signed-leaf.pem")
export const TEST_CN_ONLY_ROOT = read("cn-only-root.pem")
export const TEST_CN_ONLY_LEAF = read("cn-only-leaf.pem")
