import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { icons, type IconEntry } from '@phosphor-icons/core';
import { Type } from '@earendil-works/pi-ai';
import type { AgentTool } from '@earendil-works/pi-agent-core';

const require = createRequire(import.meta.url);
const catalog: readonly IconEntry[] = icons;
const names = new Set(catalog.map((icon) => icon.name));
const searchParameters = Type.Object({ query: Type.String({ maxLength: 100, description: 'Name or keyword, such as chart, teamwork, or security. Empty lists the first 40 icons.' }) });
const getParameters = Type.Object({ name: Type.String({ description: 'Exact kebab-case name from search_icons, such as chart-bar.' }) });

export function searchIcons(query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = catalog.filter((icon) => {
    const text = [icon.name, icon.alias?.name ?? '', ...icon.tags, ...icon.categories].join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  }).sort((a, b) => Number(b.name === query.trim().toLowerCase()) - Number(a.name === query.trim().toLowerCase()) || a.name.localeCompare(b.name));
  return { total: matches.length, names: matches.slice(0, 40).map((icon) => icon.name) };
}

export async function getIconSvg(name: string): Promise<string> {
  // Resolve only catalog entries, never caller-supplied filesystem paths.
  if (!names.has(name)) throw new Error('Unknown Phosphor icon. Use search_icons to find an exact name.');
  const filename = require.resolve(`@phosphor-icons/core/assets/duotone/${name}-duotone.svg`);
  const [svg, license] = await Promise.all([
    fs.readFile(filename, 'utf8'),
    fs.readFile(path.resolve(path.dirname(filename), '../../LICENSE'), 'utf8'),
  ]);
  return svg.replace('<svg ', '<svg width="48" height="48" aria-hidden="true" focusable="false" ')
    .replace('>', `><!-- Phosphor Icons: ${name} (duotone)\n${license.replaceAll('--', '—')}\n-->`);
}

export function createIconTools(): AgentTool[] {
  const searchTool: AgentTool<typeof searchParameters> = {
      name: 'search_icons', label: 'Search Icons',
      description: 'Search the local Phosphor duotone icon catalog by name, category, or keyword. Returns up to 40 exact names. Use a result directly as <ph-icon name="NAME" size="48"></ph-icon> in slide HTML. No get_icon call is needed. Narrow the query if there are more results. Does not change deck files.',
      parameters: searchParameters,
      execute: async (_id, params) => {
        const result = searchIcons(params.query);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], details: result };
      },
    };
  const getTool: AgentTool<typeof getParameters> = {
      name: 'get_icon', label: 'Get Icon',
      description: 'Get raw Phosphor duotone SVG only when raw SVG is explicitly needed. For normal slide icons use <ph-icon name="NAME" size="48"></ph-icon> instead; the runtime resolves the exact asset. Raw SVG must keep its license comment. No network or file changes.',
      parameters: getParameters,
      execute: async (_id, params) => ({ content: [{ type: 'text', text: await getIconSvg(params.name) }], details: { name: params.name, weight: 'duotone' } }),
    };
  return [searchTool, getTool];
}
