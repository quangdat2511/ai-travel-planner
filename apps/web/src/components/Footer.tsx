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
      </div>
    </footer>
  );
}
