/**
 * 凭据解析。**仓库里永远不放账号密码**，运行期按下面的顺序找：
 *
 *   1. 环境变量        DANKE_EMAIL / DANKE_PASSWORD（最推荐，CI 和临时用都方便）
 *   2. 本地文件        ~/.dsh/danke.json  →  {"email": "...", "password": "..."}
 *                      （这个路径已写进 .gitignore；文件权限建议自己收紧）
 *   3. Windows 凭据管理器（只在 Windows 上、且 config.useWindowsCredential 明确打开时）
 *                      目标名默认 `DanTaMCP_UIS`，内容是「用户名 / 密码」两段
 *
 * 账号可以是学号（会自动补 @m.fudan.edu.cn），也可以是完整邮箱。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'

export const DEFAULT_WINDOWS_TARGET = 'DanTaMCP_UIS'

export function localCredentialFile() {
  const override = process.env.DANKE_CREDENTIAL_FILE
  if (override && override.trim()) return override.trim()
  return path.join(os.homedir(), '.dsh', 'danke.json')
}

function normalizeEmail(email) {
  const value = String(email || '').trim()
  if (!value) return ''
  return value.includes('@') ? value : `${value}@m.fudan.edu.cn`
}

function readCredentialFile(file) {
  if (!fs.existsSync(file)) return null
  let parsed = null
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`凭据文件不是合法 JSON：${file}（${error.message}）`)
  }
  const email = parsed && (parsed.email || parsed.user || parsed.username)
  const password = parsed && (parsed.password || parsed.pass)
  if (!email || !password) throw new Error(`凭据文件缺 email 或 password：${file}`)
  return { email: normalizeEmail(email), password: String(password), source: `file:${file}` }
}

const POWERSHELL_READ = String.raw`
$ErrorActionPreference = 'Stop'
$target = $env:DANKE_WIN_TARGET
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class DanKeCred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public UInt32 Flags; public UInt32 Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public UInt32 CredentialBlobSize; public IntPtr CredentialBlob;
    public UInt32 Persist; public UInt32 AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredReadW(string target, UInt32 type, UInt32 flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr buffer);
}
"@
$ptr = [IntPtr]::Zero
if (-not [DanKeCred]::CredReadW($target, 1, 0, [ref]$ptr)) { exit 3 }
try {
  $cred = [System.Runtime.InteropServices.Marshal]::PtrToStructure($ptr, [type][DanKeCred+CREDENTIAL])
  $bytes = [byte[]]::new($cred.CredentialBlobSize)
  [System.Runtime.InteropServices.Marshal]::Copy($cred.CredentialBlob, $bytes, 0, $cred.CredentialBlobSize)
  $password = [System.Text.Encoding]::Unicode.GetString($bytes).Replace(([string][char]0), '')
  $obj = [ordered]@{ user = $cred.UserName; password = $password }
  [Console]::Out.Write(($obj | ConvertTo-Json -Compress))
} finally {
  [DanKeCred]::CredFree($ptr)
}
`

/** 从 Windows 凭据管理器读一条「用户名/密码」型凭据。读不到返回 null。 */
export function readWindowsCredential(target = DEFAULT_WINDOWS_TARGET, { timeoutMs = 8000 } = {}) {
  if (process.platform !== 'win32') return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_READ],
      { timeout: timeoutMs, windowsHide: true, env: { ...process.env, DANKE_WIN_TARGET: target } },
      (error, stdout) => {
        if (error) {
          if (error.code === 3 || /exit code 3/.test(String(error.message))) return resolve(null)
          return reject(new Error(`读 Windows 凭据失败（${target}）：${error.message}`))
        }
        try {
          const parsed = JSON.parse(String(stdout).trim())
          if (!parsed.user || !parsed.password) return resolve(null)
          resolve({ email: normalizeEmail(parsed.user), password: String(parsed.password), source: `wincred:${target}` })
        } catch {
          resolve(null)
        }
      },
    )
    child.on('error', () => resolve(null))
  })
}

/**
 * 按优先级找一组可用凭据；找不到返回 null。
 * @param {{file?:string, useWindowsCredential?:boolean, windowsCredentialTarget?:string}} [options]
 */
export async function loadCredential(options = {}) {
  const envEmail = process.env.DANKE_EMAIL
  const envPassword = process.env.DANKE_PASSWORD
  if (envEmail && envPassword) {
    return { email: normalizeEmail(envEmail), password: envPassword, source: 'env' }
  }
  const file = options.file || localCredentialFile()
  const fromFile = readCredentialFile(file)
  if (fromFile) return fromFile
  if (options.useWindowsCredential) {
    const fromWin = await readWindowsCredential(options.windowsCredentialTarget || DEFAULT_WINDOWS_TARGET)
    if (fromWin) return fromWin
  }
  return null
}

export const CREDENTIAL_HELP = [
  '没找到旦克凭据。三种给法，任选其一：',
  '  1) 环境变量：DANKE_EMAIL=2630xxxx DANKE_PASSWORD=你的UIS密码',
  `  2) 本地文件：${localCredentialFile()}`,
  '     {"email": "2630xxxx", "password": "你的UIS密码"}',
  '  3) Windows 凭据管理器：目标名 DanTaMCP_UIS（需在插件 config 里开 useWindowsCredential: true）',
].join('\n')
