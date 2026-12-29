// The connectors' sign-ins over the user's documents, where each connector's is a row of its own.
import { OAuthStore } from '../../agent/mcp-auth';
import type { TextFiles } from '../../json-file';
import type { Cipher } from '../../settings';
import { DOCUMENTS_DIR } from './documents';

const FILE = `${DOCUMENTS_DIR}/mcp-oauth.json`;

type SignIn = ReturnType<OAuthStore['get']>;

export class RowOAuthStore extends OAuthStore {
  constructor(
    private readonly files: TextFiles,
    private readonly sealer: Cipher
  ) {
    super(FILE, sealer);
  }

  /** Nothing is held: each question reads the copy of the documents. */
  override reload(): void {}

  private signIns(): Record<string, SignIn> {
    const sealed = this.files.read(FILE);

    return sealed ? (JSON.parse(this.sealer.decrypt(sealed)) as Record<string, SignIn>) : {};
  }

  private keep(records: Record<string, SignIn>): void {
    this.files.write(FILE, this.sealer.encrypt(JSON.stringify(records)));
  }

  override get(name: string): SignIn {
    const records = this.signIns();

    return Object.hasOwn(records, name) ? records[name] : {};
  }

  override set(name: string, patch: SignIn): void {
    this.keep({ ...this.signIns(), [name]: { ...this.get(name), ...patch } });
  }

  override clear(name: string): void {
    const { [name]: _cleared, ...rest } = this.signIns();
    this.keep(rest);
  }

  override clearTokens(name: string): void {
    const signIn = this.get(name);
    if (signIn.tokens) {
      const { tokens: _cleared, ...rest } = signIn;
      this.keep({ ...this.signIns(), [name]: rest });
    }
  }
}
