// 作者：Lethe；创建日期：2026-12-21。
// 构建飞牛 fnOS Native 原生应用包（.fpk），支持同时产出 x86 (amd64) 与 arm (arm64)。
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const templateDir = path.join(root, 'deploy/fnos');
const iconSource = path.join(root, 'desktop-rust/src-tauri/icons/icon.png');
const versionFile = path.join(root, 'release/version.json');
const changelogFile = path.join(root, 'internal/app/changelog/catalog.json');

const ARCH_MAP = {
  amd64: { goarch: 'amd64', fpkPlatform: 'x86', label: 'x86' },
  x86: { goarch: 'amd64', fpkPlatform: 'x86', label: 'x86' },
  arm64: { goarch: 'arm64', fpkPlatform: 'arm', label: 'arm' },
  arm: { goarch: 'arm64', fpkPlatform: 'arm', label: 'arm' },
};

function parseArgs(argv) {
  const opts = {
    arches: ['amd64', 'arm64'],
    outDir: path.join(root, '.local/fnos-fpk'),
    buildFrontend: false,
    fnpack: '',
    key: '',
    cert: '',
    nosign: true,
    keepStage: false,
  };
  for (const arg of argv) {
    if (arg.startsWith('--arch=')) {
      opts.arches = arg.slice(7).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--out=')) {
      opts.outDir = path.resolve(root, arg.slice(6));
    } else if (arg.startsWith('--fnpack=')) {
      opts.fnpack = path.resolve(arg.slice(9));
    } else if (arg.startsWith('--key=')) {
      opts.key = path.resolve(arg.slice(6));
      opts.nosign = false;
    } else if (arg.startsWith('--cert=')) {
      opts.cert = path.resolve(arg.slice(7));
      opts.nosign = false;
    } else if (arg === '--sign') {
      opts.nosign = false;
    } else if (arg === '--nosign') {
      opts.nosign = true;
    } else if (arg === '--build-frontend') {
      opts.buildFrontend = true;
    } else if (arg === '--keep-stage') {
      opts.keepStage = true;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return opts;
}

function runChecked(command, args, options = {}) {
  const res = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (res.error) {
    throw new Error(`${command} 启动失败：${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`${command} 执行失败，退出码：${res.status}`);
  }
}

function findFnpack(explicit) {
  if (explicit) {
    if (!fs.existsSync(explicit)) throw new Error(`指定的 fnpack 不存在：${explicit}`);
    return explicit;
  }
  const candidates = [
    path.join(root, '.local/tools/fnpack.exe'),
    path.join(root, '.local/tools/fnpack'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  const probe = spawnSync('fnpack', ['--help'], { stdio: 'ignore' });
  if (probe.status === 0) return 'fnpack';
  throw new Error('未找到 fnpack 工具。请先从 https://static2.fnnas.com/fnpack/fnpack-1.3.4-windows-amd64 下载到 .local/tools/fnpack.exe，或通过 --fnpack= 传入路径。');
}

function readVersion() {
  const v = JSON.parse(fs.readFileSync(versionFile, 'utf8')).version;
  if (!/^\d+\.\d+\.\d+$/.test(v)) {
    throw new Error(`飞牛 manifest 版本必须为 X.Y.Z 格式，当前为：${v}`);
  }
  return v;
}

function readChangelog() {
  const raw = JSON.parse(fs.readFileSync(changelogFile, 'utf8'));
  const entries = [...(raw.entries || [])].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const latestDate = entries[0]?.date;
  const text = entries
    .filter((item) => item.date === latestDate)
    .map((item) => item.title)
    .filter(Boolean)
    .join('；')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  return {
    catalogue: raw,
    summary: (text || 'OpsDeck 云舵飞牛原生版发布').slice(0, 200),
    releaseNotes: entries
      .filter((item) => item.date === latestDate)
      .map((item) => `${item.title}\n${item.description}`)
      .join('\n\n')
      .slice(0, 3500),
  };
}

function findPython() {
  for (const bin of ['python3', 'python']) {
    const res = spawnSync(bin, ['--version'], { stdio: 'ignore' });
    if (!res.error && res.status === 0) return bin;
  }
  throw new Error('未找到 Python（需要 python3 或 python 并安装 Pillow）');
}

function ensureIcons(stageDir) {
  const uiImages = path.join(stageDir, 'app/ui/images');
  fs.mkdirSync(uiImages, { recursive: true });
  const py = [
    'from PIL import Image',
    `src = Image.open(${JSON.stringify(iconSource)}).convert("RGBA")`,
    `src.resize((64, 64), Image.LANCZOS).save(${JSON.stringify(path.join(stageDir, 'ICON.PNG'))})`,
    `src.resize((256, 256), Image.LANCZOS).save(${JSON.stringify(path.join(stageDir, 'ICON_256.PNG'))})`,
    `src.resize((64, 64), Image.LANCZOS).save(${JSON.stringify(path.join(uiImages, 'icon_64.png'))})`,
    `src.resize((256, 256), Image.LANCZOS).save(${JSON.stringify(path.join(uiImages, 'icon_256.png'))})`,
  ].join('\n');
  runChecked(findPython(), ['-c', py]);
}

function writeLF(filePath, content) {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  fs.writeFileSync(filePath, normalized, { encoding: 'utf8' });
}

function copyTemplate(stageDir, { version, platform, changelogSummary }) {
  fs.cpSync(templateDir, stageDir, {
    recursive: true,
    filter: (src) => {
      const base = path.basename(src);
      return base !== 'README.md' && base !== 'manifest.tmpl';
    },
  });

  const tmpl = fs.readFileSync(path.join(templateDir, 'manifest.tmpl'), 'utf8');
  const manifest = tmpl
    .replaceAll('{{VERSION}}', version)
    .replaceAll('{{PLATFORM}}', platform)
    .replaceAll('{{CHANGELOG}}', changelogSummary);
  writeLF(path.join(stageDir, 'manifest'), manifest);

  // 确保 cmd 下所有生命周期脚本为 UTF-8 无 BOM + LF 换行并授予执行位。
  const cmdDir = path.join(stageDir, 'cmd');
  for (const name of fs.readdirSync(cmdDir)) {
    const file = path.join(cmdDir, name);
    if (fs.statSync(file).isFile()) {
      writeLF(file, fs.readFileSync(file, 'utf8'));
      try {
        fs.chmodSync(file, 0o755);
      } catch {
        // Windows 文件系统不保存 POSIX 执行位，交由 fnpack 处理。
      }
    }
  }
}

function copyFrontend(stageDir, { version, catalogue, releaseNotes }) {
  const distDir = path.join(root, 'frontend/dist');
  const webDir = path.join(stageDir, 'app/web');
  fs.cpSync(distDir, webDir, {
    recursive: true,
    filter: (source) => !path.relative(distDir, source).split(path.sep).includes('live2d'),
  });
  writeLF(
    path.join(stageDir, 'app/release-version.json'),
    JSON.stringify({ version, edition: 'oss', distribution: 'fnos-fpk', componentVersions: { frontend: version, backend: version } }) + '\n',
  );
  writeLF(
    path.join(stageDir, 'app/changelog.json'),
    JSON.stringify({ ...catalogue, version, edition: 'oss', mode: 'all', releaseNotes }) + '\n',
  );
}

function fixFpkPermissions(fpkPath) {
  // Windows 下 fnpack 会丢失 POSIX 执行位并将权限写成 0666/0777，
  // 对未签名包进行一次重封装，将目录、cmd/* 与 autoship 设为 0755，其余文件设为 0644。
  const py = `
import hashlib, io, os, re, tarfile
path = ${JSON.stringify(fpkPath)}
tmp = path + ".tmp"

def fix_mode(info, is_exec=False):
    if info.isdir():
        info.mode = 0o755
    elif is_exec:
        info.mode = 0o755
    else:
        info.mode = 0o644
    info.uid = 0
    info.gid = 0
    info.uname = "root"
    info.gname = "root"
    return info

def rewrite_app_tgz(raw_bytes):
    out = io.BytesIO()
    with tarfile.open(fileobj=io.BytesIO(raw_bytes), mode="r:gz") as src, \\
         tarfile.open(fileobj=out, mode="w:gz", format=tarfile.GNU_FORMAT) as dst:
        for member in src.getmembers():
            name = member.name.lstrip("./")
            data = src.extractfile(member) if member.isfile() else None
            fix_mode(member, is_exec=(name == "autoship"))
            dst.addfile(member, data)
    return out.getvalue()

entries = []
app_md5 = None
with tarfile.open(path, mode="r:gz") as src:
    for member in src.getmembers():
        name = member.name.lstrip("./")
        if member.isfile():
            raw = src.extractfile(member).read()
            if name == "app.tgz":
                raw = rewrite_app_tgz(raw)
                app_md5 = hashlib.md5(raw).hexdigest()
                member.size = len(raw)
            fix_mode(member, is_exec=name.startswith("cmd/"))
            entries.append((member, raw))
        else:
            fix_mode(member, is_exec=False)
            entries.append((member, None))

with tarfile.open(tmp, mode="w:gz", format=tarfile.GNU_FORMAT) as dst:
    for member, raw in entries:
        name = member.name.lstrip("./")
        if raw is not None and name == "manifest":
            text = raw.decode("utf-8").replace("\\r\\n", "\\n").replace("\\r", "\\n")
            if app_md5:
                if re.search(r"^checksum\\s*=.*$", text, flags=re.M):
                    text = re.sub(r"^checksum\\s*=.*$", f"checksum                   = {app_md5}", text, flags=re.M)
                else:
                    text = text.rstrip("\\n") + f"\\nchecksum                   = {app_md5}\\n"
            raw = text.encode("utf-8")
            member.size = len(raw)
        if raw is not None:
            dst.addfile(member, io.BytesIO(raw))
        else:
            dst.addfile(member)

os.replace(tmp, path)
`;
  runChecked(findPython(), ['-c', py]);
}

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const fnpack = findFnpack(opts.fnpack);
  const version = readVersion();
  const { catalogue, summary, releaseNotes } = readChangelog();

  const distIndex = path.join(root, 'frontend/dist/index.html');
  if (opts.buildFrontend || !fs.existsSync(distIndex)) {
    console.log('正在构建前端静态资源...');
    runChecked(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
      cwd: path.join(root, 'frontend'),
      shell: process.platform === 'win32',
    });
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const results = [];

  for (const rawArch of opts.arches) {
    const target = ARCH_MAP[rawArch];
    if (!target) throw new Error(`不支持的架构：${rawArch}（可选 amd64 / x86 / arm64 / arm）`);

    const stageDir = fs.mkdtempSync(path.join(opts.outDir, `.stage-${target.label}-`));
    try {
      console.log(`\n=== 构建飞牛 fnOS .fpk：${target.label} (${target.goarch}) v${version} ===`);
      copyTemplate(stageDir, { version, platform: target.fpkPlatform, changelogSummary: summary });
      ensureIcons(stageDir);
      copyFrontend(stageDir, { version, catalogue, releaseNotes });

      const binPath = path.join(stageDir, 'app/autoship');
      runChecked(
        'go',
        [
          'build',
          '-trimpath',
          `-ldflags=-s -w -X autoship/internal/app.ServerBuildVersion=${version}`,
          '-o',
          binPath,
          './cmd/autoship',
        ],
        {
          env: {
            ...process.env,
            GOFLAGS: '',
            CGO_ENABLED: '0',
            GOOS: 'linux',
            GOARCH: target.goarch,
          },
        },
      );

      const packArgs = ['build', '-d', stageDir];
      if (opts.nosign) {
        packArgs.push('--nosign');
      } else {
        if (opts.key) packArgs.push('--key', opts.key);
        if (opts.cert) packArgs.push('--cert', opts.cert);
      }
      runChecked(fnpack, packArgs, { cwd: opts.outDir });

      const builtFile = path.join(opts.outDir, 'opsdeck.fpk');
      if (!fs.existsSync(builtFile)) {
        throw new Error(`未找到 fnpack 产物：${builtFile}`);
      }
      const finalName = `OpsDeck-fnos-${version}-${target.label}.fpk`;
      const finalPath = path.join(opts.outDir, finalName);
      if (fs.existsSync(finalPath)) fs.rmSync(finalPath, { force: true });
      fs.renameSync(builtFile, finalPath);
      if (opts.nosign) {
        fixFpkPermissions(finalPath);
      }

      const size = fs.statSync(finalPath).size;
      const digest = sha256(finalPath);
      results.push({ name: finalName, path: finalPath, arch: target.goarch, platform: target.fpkPlatform, size, sha256: digest });
      console.log(`已生成：${finalPath} (${(size / 1024 / 1024).toFixed(2)} MB) SHA256=${digest}`);
    } finally {
      if (!opts.keepStage) {
        fs.rmSync(stageDir, { recursive: true, force: true });
      }
    }
  }

  const manifestOut = path.join(opts.outDir, 'checksums.txt');
  writeLF(manifestOut, results.map((r) => `${r.sha256}  ${r.name}`).join('\n') + '\n');
  console.log(`\n全部完成，校验文件已写入：${manifestOut}`);
}

try {
  main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
