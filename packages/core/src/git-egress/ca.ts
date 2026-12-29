import { createPrivateKey, webcrypto, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type * as X509Types from '@peculiar/x509';

type X509Library = typeof X509Types;

// oxlint-disable-next-line user-scopes/no-module-state -- a library, loaded once.
let library: Promise<X509Library> | undefined;

/**
 * The certificate library, loaded when the first certificate is made, not when this file is. It needs `reflect-metadata` to be loaded
 * before it, which a static import cannot promise once a bundler or loader orders the modules: the desktop app failed to start on it.
 */
function loadX509(): Promise<X509Library> {
  library ??= (async () => {
    await import('reflect-metadata');
    const x509 = await import('@peculiar/x509');
    x509.cryptoProvider.set(webcrypto as unknown as Crypto);

    return x509;
  })();

  return library;
}

const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;
const CA_YEARS = 10;
const LEAF_DAYS = 7;

const years = (count: number) => new Date(Date.now() + count * 365 * 86_400_000);
const days = (count: number) => new Date(Date.now() + count * 86_400_000);

const pemOfPrivateKey = async (key: CryptoKey): Promise<string> => {
  const der = Buffer.from(await webcrypto.subtle.exportKey('pkcs8', key));

  return `-----BEGIN PRIVATE KEY-----\n${der.toString('base64').replace(/(.{64})/g, '$1\n')}\n-----END PRIVATE KEY-----\n`;
};

export interface Leaf {
  /** The certificate and its key, as PEM, for a TLS server. */
  cert: string;
  key: string;
}

/**
 * This server's own certificate authority, for the one job of answering HTTPS to git hosts on behalf of a computer, so the credential
 * can be added to the request here. Computers trust the certificate (never the key). It is made once, kept next to the server's other
 * private data, and signs a short-lived certificate for each host asked for.
 */
export class CertificateAuthority {
  private readonly leaves = new Map<string, Promise<Leaf>>();

  private constructor(
    readonly certificatePem: string,
    private readonly signingKey: CryptoKey,
    private readonly subject: string
  ) {}

  /** Loads the authority from `folder`, making it the first time. */
  static async open(folder: string): Promise<CertificateAuthority> {
    const certFile = `${folder}/git-egress-ca.pem`;
    const keyFile = `${folder}/git-egress-ca.key`;
    if (existsSync(certFile) && existsSync(keyFile)) {
      const certificatePem = readFileSync(certFile, 'utf8');
      const key = createPrivateKey(readFileSync(keyFile, 'utf8'));
      const signingKey = await webcrypto.subtle.importKey('pkcs8', key.export({ type: 'pkcs8', format: 'der' }), { name: 'ECDSA', namedCurve: 'P-256' }, true, [
        'sign'
      ]);

      return new CertificateAuthority(certificatePem, signingKey as unknown as CryptoKey, new X509Certificate(certificatePem).subject);
    }

    const x509 = await loadX509();
    const keys = (await webcrypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])) as CryptoKeyPair;
    const subject = 'CN=Git credential egress CA';
    const certificate = await x509.X509CertificateGenerator.createSelfSigned({
      serialNumber: '01',
      name: subject,
      notBefore: new Date(Date.now() - 3_600_000),
      notAfter: years(CA_YEARS),
      signingAlgorithm: ALGORITHM,
      keys,
      extensions: [
        new x509.BasicConstraintsExtension(true, 0, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true),
        await x509.SubjectKeyIdentifierExtension.create(keys.publicKey)
      ]
    });
    mkdirSync(dirname(certFile), { recursive: true });
    const pem = `${certificate.toString('pem')}\n`;
    writeFileSync(certFile, pem);
    writeFileSync(keyFile, await pemOfPrivateKey(keys.privateKey), { mode: 0o600 });

    return new CertificateAuthority(pem, keys.privateKey, subject);
  }

  /** A certificate for one host, signed by this authority. Kept for as long as it is valid, then made again. */
  leafFor(host: string): Promise<Leaf> {
    let leaf = this.leaves.get(host);
    if (!leaf) {
      leaf = this.makeLeaf(host);
      this.leaves.set(host, leaf);
      // A day short of expiry the entry is dropped, so the next connection gets a fresh one.
      setTimeout(() => this.leaves.delete(host), (LEAF_DAYS - 1) * 86_400_000).unref();
    }

    return leaf;
  }

  private async makeLeaf(host: string): Promise<Leaf> {
    const x509 = await loadX509();
    const keys = (await webcrypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify'])) as CryptoKeyPair;
    const isAddress = /^[\d.]+$/.test(host) || host.includes(':');
    const certificate = await x509.X509CertificateGenerator.create({
      serialNumber: Buffer.from(webcrypto.getRandomValues(new Uint8Array(12))).toString('hex'),
      subject: `CN=${host}`,
      issuer: this.subject,
      notBefore: new Date(Date.now() - 3_600_000),
      notAfter: days(LEAF_DAYS),
      signingAlgorithm: ALGORITHM,
      publicKey: keys.publicKey,
      signingKey: this.signingKey,
      extensions: [
        new x509.BasicConstraintsExtension(false, undefined, true),
        new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true),
        new x509.ExtendedKeyUsageExtension([x509.ExtendedKeyUsage.serverAuth], false),
        new x509.SubjectAlternativeNameExtension([{ type: isAddress ? 'ip' : 'dns', value: host }], false)
      ]
    });

    return { cert: `${certificate.toString('pem')}\n${this.certificatePem}`, key: await pemOfPrivateKey(keys.privateKey) };
  }
}
