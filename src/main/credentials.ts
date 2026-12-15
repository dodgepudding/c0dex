import { safeStorage } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export class CredentialStore {
  private readonly file: string;
  constructor(private readonly directory: string) { this.file = path.join(directory, 'provider-key.enc'); }
  private profileFile(id: string): string {
    if (!/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new Error('Invalid service ID');
    const file = path.join(this.directory, `provider-${id}.enc`);
    if (id === 'legacy' && !fs.existsSync(file) && fs.existsSync(this.file)) fs.renameSync(this.file, file);
    return file;
  }

  read(id: string | null): string | null {
    if (!id) return null;
    const file = this.profileFile(id);
    if (!fs.existsSync(file)) return null;
    if (!safeStorage.isEncryptionAvailable()) throw new Error('System secure storage is unavailable');
    return safeStorage.decryptString(fs.readFileSync(file));
  }

  write(key: string, id: string): void {
    const file = this.profileFile(id);
    if (!safeStorage.isEncryptionAvailable()) throw new Error('System secure storage is unavailable');
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, safeStorage.encryptString(key), { mode: 0o600 });
    fs.renameSync(temporary, file);
  }

  clear(id: string): void { fs.rmSync(this.profileFile(id), { force: true }); }
}
