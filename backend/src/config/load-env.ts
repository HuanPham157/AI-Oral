import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

function findWorkspaceRoot(startDirectory: string): string | null {
  let directory = resolve(startDirectory);

  while (true) {
    if (existsSync(resolve(directory, 'next.config.ts'))) return directory;
    const parent = dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

/** Nạp cấu hình chung từ .env.local ở thư mục gốc; production dùng biến môi trường của host. */
export function loadEnvFile() {
  const workspaceRoot = findWorkspaceRoot(process.cwd());
  if (!workspaceRoot) return;

  const envFile = resolve(workspaceRoot, '.env.local');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}
