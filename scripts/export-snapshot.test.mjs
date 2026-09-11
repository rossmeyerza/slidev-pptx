import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../apps/server/dist/core/config.js';
import { ensureDataDirs } from '../apps/server/dist/core/storage.js';
import { DeckStore } from '../apps/server/dist/decks/decks.js';
import { ExportService } from '../apps/server/dist/export/exporter.js';
import { getIconSvg } from '../apps/server/dist/agent/phosphorIcons.js';
import { refreshTailwind } from '../apps/server/dist/agent/tailwind.js';

for (const format of ['pptx', 'pdf', 'pptx-native']) {
  test(`${format} exports the captured revision after live files change`, { timeout: 60_000 }, async (t) => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'deckhand-export-revision-'));
    t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
    const config = loadConfig({ DECKHAND_DATA_DIR: dataDir, DEFAULT_SCAFFOLD: 'custom-html' });
    config.export.timeoutMs = 40_000;
    await ensureDataDirs(dataDir);
    const decks = new DeckStore(config);
    const deck = await decks.create({ title: 'Fixed revision', ownerUserId: 'test' });
    const root = decks.deckPath(deck.meta.id);
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'deck.json'), 'utf8'));
    const slidePath = path.join(root, manifest.slides[0]);
    const slide = (await fs.readFile(slidePath, 'utf8')).replace('<section', '<section xyz="fade up duration-5 stagger-1"').replace('</section>', '<deck-chart label="Revenue" style="position:absolute;left:600px;top:320px;width:500px;height:240px">{"xAxis":{"type":"category","data":["Q1","Q2"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[20,40]}]}</deck-chart></section>');
    await fs.writeFile(slidePath, slide.replace('</section>', `<deck-diagram style="position:absolute;left:600px;top:40px;width:550px;height:260px">flowchart LR\n Brief --> Draft --> Review</deck-diagram><div class="tw:absolute tw:right-[32px] tw:bottom-[32px] tw:text-[#2463eb]">${await getIconSvg('chart-bar')}<ph-icon name="chart-bar" size="48"></ph-icon><rough-notation type="circle" color="red">Versioned annotation</rough-notation></div></section>`));
    await refreshTailwind({
      readFile: (file) => fs.readFile(path.join(root, file)),
      writeFile: async (file, content) => { await fs.writeFile(path.join(root, file), content); return file; },
    }, true);
    const exporter = new ExportService(config, decks);
    const queued = await exporter.start(deck.meta.id, { format });
    // The live deck cannot render after this change. The captured input can.
    await fs.writeFile(path.join(decks.deckPath(deck.meta.id), 'deck.json'), '{ invalid live manifest');
    let job;
    const deadline = Date.now() + 45_000;
    do {
      job = await exporter.get(queued.id);
      if (!['queued', 'running'].includes(job.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    assert.equal(job.status, 'succeeded', job.error);
    assert.equal(job.sourceRevision, queued.sourceRevision);
    assert.match(job.sourceRevision, /^[a-f0-9]{64}$/);
    assert.ok((await fs.stat(job.outputPath)).size > 0);
    if (format !== 'pdf') assert.equal(job.verification.ok, true);
    const input = path.join(dataDir, 'export-inputs', queued.id);
    while (Date.now() < deadline && await fs.access(input).then(() => true, () => false)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await assert.rejects(fs.access(input));
  });
}
