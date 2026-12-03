import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const FONTS_ROOT = resolve(SCRIPT_DIR, "../public/fonts");
const FORCE = process.argv.includes("--force");

/**
 * Unmodified official Fontshare WOFF2 files (Pasangan B).
 * License: ITF Free Font License (FFL) v2.0 — self-hosting allowed without
 * modifying, subsetting, renaming, or publicly redistributing raw binaries.
 */
const FONT_ASSETS = [
  {
    family: "Erode",
    weight: 600,
    relativePath: "erode/Erode-Semibold.woff2",
    url: "https://cdn.fontshare.com/wf/D7VESJV4FFHSHNE2EEZ6KB4HZX56LNL6/FTJIXQI4AA2BQVKSC2JJO2XDBG3WG7YU/AL47FDSJFHTXHQ4H2QPW6HPE5NZMJPEX.woff2",
  },
  {
    family: "Erode",
    weight: 700,
    relativePath: "erode/Erode-Bold.woff2",
    url: "https://cdn.fontshare.com/wf/W4KADQUTXSBS5JFKL5R6O3OD5Y2HUMPK/FUANNLITZ24BKB6NQZP3QPJP2PCYZG4I/4MK6ECKUA53PDOTLFHJC57TECDKREBGM.woff2",
  },
  {
    family: "Gambetta",
    weight: 400,
    relativePath: "gambetta/Gambetta-Regular.woff2",
    url: "https://cdn.fontshare.com/wf/UZPXFLPCL3LPXEMLR5DTVJKV74OXXAV4/6OFIA3NPHGHWKE52SKZL7EQ4WH22JUMB/ODDSCHC7OZCRRQJDJV5LMJKTGF7URFO4.woff2",
  },
  {
    family: "Gambetta",
    weight: 500,
    relativePath: "gambetta/Gambetta-Medium.woff2",
    url: "https://cdn.fontshare.com/wf/LTP7L3IV35TGGKXISPM35MXAMA7PX7BF/JOULNGXDDVVIJYXX35DI2FQJG2H4EOGJ/UMQTMTAEPCAFNEJDVEURBIXJENGOHOWO.woff2",
  },
  {
    family: "Gambetta",
    weight: 600,
    relativePath: "gambetta/Gambetta-Semibold.woff2",
    url: "https://cdn.fontshare.com/wf/65DOO47KPW62HT2XE74NDRJWHMMD66TW/5PVPZKX2K4M6LDOCQUGGRQ7DLAVNXB2D/6KRVTMHEY26GBVOWXYL6F3ZLGUXE5ZD5.woff2",
  },
  {
    family: "General Sans",
    weight: 400,
    relativePath: "general-sans/GeneralSans-Regular.woff2",
    url: "https://cdn.fontshare.com/wf/MFQT7HFGCR2L5ULQTW6YXYZXXHMPKLJ3/YWQ244D6TACUX5JBKATPOW5I5MGJ3G73/7YY3ZAAE3TRV2LANYOLXNHTPHLXVWTKH.woff2",
  },
  {
    family: "General Sans",
    weight: 500,
    relativePath: "general-sans/GeneralSans-Medium.woff2",
    url: "https://cdn.fontshare.com/wf/3RZHWSNONLLWJK3RLPEKUZOMM56GO4LJ/BPDRY7AHVI3MCDXXVXTQQ76H3UXA63S3/SB2OEB6IKZPRR6JT4GFJ2TFT6HBB6AZN.woff2",
  },
  {
    family: "General Sans",
    weight: 600,
    relativePath: "general-sans/GeneralSans-Semibold.woff2",
    url: "https://cdn.fontshare.com/wf/K46YRH762FH3QJ25IQM3VAXAKCHEXXW4/ISLWQPUZHZF33LRIOTBMFOJL57GBGQ4B/3ZLMEXZEQPLTEPMHTQDAUXP5ZZXCZAEN.woff2",
  },
  {
    family: "Recia",
    weight: 500,
    relativePath: "recia/Recia-Medium.woff2",
    url: "https://cdn.fontshare.com/wf/4MYQ6SZYXY7R24PWTWBCGJ5AO2EDR3JN/ZYFYHBM6EBDRGCC2Z6U7KKNLHUBDN4BD/YNLBEMQ7XP3SU43UWNDZAIPS34435QDM.woff2",
  },
  {
    family: "Recia",
    weight: 600,
    relativePath: "recia/Recia-Semibold.woff2",
    url: "https://cdn.fontshare.com/wf/PBY56LM5FFEBDIZDNUUO76YQXDZJGC42/2CTKRJA5DZMZ47NTYGQOXKSH3D32R4QS/GPQV7JYHDGWFCQ75A2JN2FRBNZESM3IN.woff2",
  },
  {
    family: "Recia",
    weight: 700,
    relativePath: "recia/Recia-Bold.woff2",
    url: "https://cdn.fontshare.com/wf/UCVFHWZFI6VWYBJNGRULXP6L77MDNSO7/JI5ONTUPXCI7TK6W6MKI47NHH5YP6XBV/OWV5NCA5735TAGOQ3FYUNIHLKYJVZ6LI.woff2",
  },
];

function isWoff2Buffer(buf) {
  return buf.length >= 4 && buf.subarray(0, 4).toString("ascii") === "wOF2";
}

async function isValidExistingFile(filePath) {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size <= 0) {
      return 0;
    }
    const data = await readFile(filePath);
    return isWoff2Buffer(data) ? info.size : 0;
  } catch {
    return 0;
  }
}

async function downloadFont(asset) {
  const destPath = join(FONTS_ROOT, asset.relativePath);
  await mkdir(dirname(destPath), { recursive: true });

  if (!FORCE) {
    const existingSize = await isValidExistingFile(destPath);
    if (existingSize > 0) {
      return { ...asset, status: "cached", bytes: existingSize, destPath };
    }
  }

  const response = await fetch(asset.url, {
    headers: {
      "User-Agent": "kliplah-font-setup/1.0",
    },
  });

  if (!response.ok) {
    throw new Error(
      `Failed to download ${asset.relativePath}: HTTP ${response.status} ${response.statusText}`,
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  if (buffer.length === 0 || !isWoff2Buffer(buffer)) {
    throw new Error(
      `Downloaded payload for ${asset.relativePath} is empty or not a valid WOFF2 binary`,
    );
  }

  const tmpPath = `${destPath}.tmp-${process.pid}`;
  try {
    await writeFile(tmpPath, buffer);
    await rename(tmpPath, destPath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }

  return { ...asset, status: "downloaded", bytes: buffer.length, destPath };
}

async function main() {
  console.log(`Setting up ${FONT_ASSETS.length} Fontshare WOFF2 files in ${FONTS_ROOT}...`);
  const results = [];
  for (const asset of FONT_ASSETS) {
    const result = await downloadFont(asset);
    results.push(result);
    console.log(
      `[${result.status}] ${result.relativePath} (${result.family} ${result.weight}) — ${result.bytes} bytes`,
    );
  }
  const totalBytes = results.reduce((sum, item) => sum + item.bytes, 0);
  console.log(`Done: ${results.length} WOFF2 files verified (${totalBytes} total bytes).`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
