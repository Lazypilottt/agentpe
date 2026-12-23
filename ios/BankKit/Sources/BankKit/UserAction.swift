import Foundation

#if canImport(CryptoKit)
  import CryptoKit
#else
  import Crypto
#endif

/// Signs the proof that the user tapped approve just now, for one payee and amount.
/// See "Proof of a user action" in docs/api.md.
///
/// The key is made on the phone, stays in memory and is gone after signing out. The switch learns
/// only the public half.
actor UserActionSigner {
  private let client: SwitchClient
  private let userId: String
  private let key = P256.Signing.PrivateKey()
  private var keyId: String?

  init(client: SwitchClient, userId: String) {
    self.client = client
    self.userId = userId
  }

  func sign(_ approval: Approval) async throws -> String {
    let keyId = try await registeredKeyId()
    // The switch checks the time against its own, simulated clock.
    let clock: SimulatedClock = try await client.get("/sim/clock")
    let now = Int(clock.now.timeIntervalSince1970)
    let claims = Claims(
      aud: "agentpe-switch", sub: userId, jti: UUID().uuidString, iat: now, exp: now + 120,
      delegationId: approval.delegationId, payeeVpa: approval.payeeVpa,
      maxAmountPaise: approval.amountPaise)
    let encoder = JSONEncoder()
    encoder.keyEncodingStrategy = .convertToSnakeCase
    let content = try [encoder.encode(Header(kid: keyId)), encoder.encode(claims)]
      .map(base64url).joined(separator: ".")
    let signature = try key.signature(for: Data(content.utf8))
    return content + "." + base64url(signature.rawRepresentation)
  }

  private func registeredKeyId() async throws -> String {
    if let keyId { return keyId }
    let point = key.publicKey.rawRepresentation
    let body: [String: JSONValue] = [
      "x": .text(base64url(point.prefix(32))), "y": .text(base64url(point.suffix(32))),
    ]
    let made = try await client.post("/me/device-keys", body, as: DeviceKey.self)
    keyId = made.id
    return made.id
  }

  private struct Header: Encodable {
    let alg = "ES256"
    let kid: String
  }

  private struct Claims: Encodable {
    let aud: String
    let sub: String
    let jti: String
    let iat: Int
    let exp: Int
    let delegationId: String
    let payeeVpa: String
    let maxAmountPaise: Int
  }
}

func base64url(_ data: Data) -> String {
  data.base64EncodedString()
    .replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
}
