const REPOSITORY = 'https://github.com/quangdat2511/ai-travel-planner';

/** The commit of the deploy, from the meta tag that the server writes (docs/contract/version.md). */
function deployCommit(doc: Document = document): string | null {
  const content = doc.querySelector('meta[name="atp-commit"]')?.getAttribute('content') ?? '';
  return /^[0-9a-f]{40}$/.test(content) ? content : null;
}

const DATA_CREDITS = [
  {
    name: 'OpenStreetMap',
    licence: 'ODbL',
    url: 'https://www.openstreetmap.org/copyright',
  },
  {
    name: 'OSRM',
    licence: null,
    url: 'https://project-osrm.org/',
  },
  {
    name: 'Wikimedia Commons',
    licence: null,
    url: 'https://commons.wikimedia.org/',
  },
  {
    name: 'Open-Meteo',
    licence: 'CC BY 4.0',
    url: 'https://open-meteo.com/',
  },
] as const;

export function Footer() {
  const commit = deployCommit();
  return (
    <footer className="site-footer" aria-label="Nguồn dữ liệu">
      <div className="container footer-inner">
        <p className="footer-title">AI Travel Planner · TP. Hồ Chí Minh</p>
        <p className="footer-credits">
          <span>Nguồn dữ liệu: </span>
          {DATA_CREDITS.map((credit, index) => (
            <span key={credit.name}>
              {index > 0 ? ' · ' : ''}
              <a href={credit.url} target="_blank" rel="noreferrer">
                {credit.name}
              </a>
              {credit.licence !== null ? ` (${credit.licence})` : ''}
            </span>
          ))}
        </p>
        {commit !== null && (
          <p className="footer-version">
            Phiên bản{' '}
            <a href={`${REPOSITORY}/commit/${commit}`} target="_blank" rel="noreferrer">
              <code>{commit.slice(0, 7)}</code>
            </a>
          </p>
        )}
      </div>
    </footer>
  );
}
