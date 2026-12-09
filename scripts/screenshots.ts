import { mkdirSync } from "node:fs";
import { chromium } from "playwright-core";

const base = process.env.BASE_URL ?? "http://127.0.0.1:3456";
const password = process.env.OWNER_PASSWORD ?? "agv-demo";
const dir = "docs/screenshots";
mkdirSync(dir, { recursive: true });

async function main() {
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: true });

async function shoot(width: number, height: number, prefix: string) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: width < 500 ? 2 : 1 });
  await page.goto(`${base}/login`);
  await page.fill("#password", password);
  await page.getByRole("button", { name: "Enter" }).click();
  await page.getByRole("heading", { name: "Latest frame" }).waitFor();
  await page.screenshot({ path: `${dir}/${prefix}-live.png` });
  await page.goto(`${base}/events`);
  await page.getByRole("heading", { name: "Log" }).waitFor();
  await page.screenshot({ path: `${dir}/${prefix}-log.png` });
  await page.goto(`${base}/ask`);
  await page.getByRole("button", { name: "When did the fox show up?" }).click();
  await page.getByText(/fox/i).first().waitFor();
  await page.screenshot({ path: `${dir}/${prefix}-ask.png` });
  await page.goto(`${base}/story`);
  await page.getByRole("heading", { name: "Overnight camera recap" }).waitFor();
  await page.screenshot({ path: `${dir}/${prefix}-story.png` });
  await page.close();
}

await shoot(390, 844, "phone");
await shoot(1280, 800, "desk");
await browser.close();
console.log(`wrote ${dir}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
