import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizePath, type Plugin } from 'vite';
import { z } from 'zod';

const repository = 'praveenthan45/LinkQ-Consulting-Website';
const archivePath = 'src/content/dailyInsights.json';
const pollInterval = 15 * 60 * 1000;
const slug = z.string().regex(/^[a-z0-9-]+$/);
const httpsUrl = z.url().refine((url) => new URL(url).protocol === 'https:');
const article = z.object({
  slug,
  date: z.iso.date(),
  title: z.string(),
  category: z.enum([
    'Industry Trends',
    'Technology & AI',
    'Business Strategy',
    'Operations & Supply Chain',
    'Case Studies',
    'Research & Reports',
  ]),
  image: z.string().regex(/^(?:daily-insights\/)?[a-z0-9-]+$/),
  imageAlt: z.string(),
  summary: z.string(),
  readTime: z.string(),
  sections: z.array(z.tuple([z.string(), z.string()])),
  keyTakeaways: z.array(z.string()),
  relatedServices: z.array(slug),
  relatedArticles: z.array(slug),
  aiGenerated: z.boolean().optional(),
  source: z.object({ publisher: z.string(), url: httpsUrl, date: z.iso.date() }).optional(),
  sources: z.array(z.object({
    publisher: z.string(), title: z.string(), url: httpsUrl, date: z.iso.date().optional(),
  })).optional(),
  imageCredit: z.object({
    title: z.string(), creator: z.string(), url: httpsUrl, licenseUrl: httpsUrl,
  }).optional(),
});
const archive = z.array(article);
const localArchive = z.array(z.looseObject({ slug: z.string() }));

function mergeArchives(localJson: string, published: z.infer<typeof archive>) {
  const local = localArchive.parse(JSON.parse(localJson));
  const seen = new Set(local.map(({ slug: key }) => key));
  const additions = published.filter(({ slug: key }) => {
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { additions, json: JSON.stringify([...additions, ...local]) };
}

export function localInsights(): Plugin {
  let sourceFile = '';
  let revision = '';
  let published: z.infer<typeof archive> = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let refreshing = false;

  return {
    name: 'linkq-local-insights',
    apply: 'serve',
    enforce: 'pre',
    configureServer(server) {
      sourceFile = normalizePath(path.resolve(server.config.root, archivePath));
      if (server.config.mode === 'test') return;

      async function sync() {
        if (refreshing) return;
        refreshing = true;
        try {
          const head = await fetch(`https://api.github.com/repos/${repository}/commits/main`, {
            signal: AbortSignal.timeout(8000),
          });
          if (!head.ok) throw new Error(`GitHub returned HTTP ${head.status}`);
          const { sha } = z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/) }).parse(await head.json());
          if (sha === revision) return;
          const response = await fetch(`https://raw.githubusercontent.com/${repository}/${sha}/${archivePath}`, {
            signal: AbortSignal.timeout(8000),
          });
          if (!response.ok) throw new Error(`Insights archive returned HTTP ${response.status}`);
          const next = archive.parse(await response.json());
          const localJson = await readFile(sourceFile, 'utf8');
          const before = mergeArchives(localJson, published);
          const after = mergeArchives(localJson, next);
          published = next;
          revision = sha;
          if (after.json !== before.json) {
            for (const module of server.moduleGraph.getModulesByFile(sourceFile) ?? []) {
              server.moduleGraph.invalidateModule(module);
            }
            server.config.logger.info(`[Insights] Synced ${after.additions.length} published posts from GitHub.`);
          }
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error);
          server.config.logger.warn(`[Insights] GitHub sync will retry in 15 minutes: ${detail}`);
        } finally {
          refreshing = false;
        }
      }

      server.middlewares.use((req, res, next) => {
        const file = req.url?.split('?')[0].match(/^\/images\/(daily-insights\/[a-z0-9-]+\.webp)$/)?.[1];
        if (!file || !revision || existsSync(path.join(server.config.publicDir, 'images', file))) return next();
        const isPublished = published.some(({ image }) => file === `${image}.webp` || file === `${image}-small.webp`);
        if (!isPublished) return next();
        res.writeHead(302, {
          Location: `https://raw.githubusercontent.com/${repository}/${revision}/public/images/${file}`,
          'Cache-Control': 'no-store',
        });
        res.end();
      });
      void sync();
      timer = setInterval(() => void sync(), pollInterval);
      timer.unref();
    },
    transform(code, id) {
      if (!published.length || id !== sourceFile) return;
      return { code: mergeArchives(code, published).json, map: null };
    },
    closeBundle() {
      clearInterval(timer);
    },
  };
}
