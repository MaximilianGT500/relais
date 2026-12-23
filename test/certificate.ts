import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto'

function tlv(tag: number, ...parts: (Buffer | string)[]): Buffer {
  const body = Buffer.concat(parts.map((part) => Buffer.from(part)))
  const length = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff]
  return Buffer.concat([Buffer.from([tag, ...length]), body])
}

const SHA256_RSA = tlv(0x30, Buffer.from('06092a864886f70d01010b0500', 'hex'))
const utc = (at: number) => tlv(0x17, `${new Date(at).toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`)
const named = (value: string) => tlv(0x30, tlv(0x31, tlv(0x30, Buffer.from('0603550403', 'hex'), tlv(0x0c, value))))

export function issueCertificate(name: string, from: number, to: number): { pem: string; key: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const body = tlv(
    0x30,
    tlv(0xa0, Buffer.from('020102', 'hex')),
    Buffer.from('020101', 'hex'),
    SHA256_RSA,
    named(name),
    tlv(0x30, utc(from), utc(to)),
    named(name),
    publicKey.export({ type: 'spki', format: 'der' }),
  )
  const signature = createSign('RSA-SHA256').update(body).sign(privateKey)
  const der = tlv(0x30, body, SHA256_RSA, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])))
  return {
    pem: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/.{64}/g, '$&\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey,
  }
}
