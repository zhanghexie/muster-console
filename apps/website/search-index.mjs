import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// This is the first output of a fresh build. No previous dist tree is required.
export function writeSearchIndex(dist, origin) {
  mkdirSync(dist, { recursive: true });
  const urls = ['/','/en/','/hosting','/en/hosting'].map(page=>origin+page);
  writeFileSync(join(dist,'robots.txt'), 'User-agent: *\nAllow: /\nSitemap: '+origin+'/sitemap.xml\n');
  writeFileSync(join(dist,'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+
    urls.map(url=>'<url><loc>'+url+'</loc></url>').join('\n')+'\n</urlset>\n');
}
