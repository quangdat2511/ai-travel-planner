import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CompassIcon,
  MagnifyingGlassIcon,
  SparkleIcon,
  UsersThreeIcon,
} from '@phosphor-icons/react';
import type { MouseEvent } from 'react';
import saigonPhoto from '../assets/saigon-blue-hour.webp';

export interface HomePageProps {
  onNavigate?: (path: string) => void;
}

const features = [
  {
    path: '/search',
    icon: MagnifyingGlassIcon,
    title: 'Tìm địa điểm',
    description: 'Lọc địa điểm theo quận, giờ mở cửa và mức giá. Xem thực đơn trước khi đi.',
    action: 'Mở trang tìm kiếm',
  },
  {
    path: '/groups',
    icon: UsersThreeIcon,
    title: 'Rủ bạn đi cùng',
    description:
      'Mời bạn bè bằng liên kết, đặt ngân sách nhóm và mức chi tiêu riêng của mỗi người.',
    action: 'Quản lý nhóm',
  },
  {
    path: '/plans',
    icon: SparkleIcon,
    title: 'Chốt lịch trình',
    description: 'Ghim hoặc bỏ địa điểm AI gợi ý, xem chi phí từng người rồi lưu để chia sẻ.',
    action: 'Đến trang lập kế hoạch',
  },
];

export function HomePage({ onNavigate }: HomePageProps) {
  function go(event: MouseEvent<HTMLAnchorElement>, path: string) {
    if (!onNavigate || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <div className="home-page">
      <section className="hero" aria-labelledby="home-heading">
        <div className="hero-content">
          <span className="hero-eyebrow">
            <CompassIcon size={15} weight="duotone" aria-hidden="true" />
            <span>Trợ lý du lịch nhóm · TP.HCM</span>
          </span>
          <h1 id="home-heading">
            Lập kế hoạch cuối tuần tại <span>TP. Hồ Chí Minh</span>
          </h1>
          <p>
            Tìm chỗ hay, rủ bạn bè và lên lịch đi chơi theo giờ mở cửa, thời gian di chuyển và ngân
            sách của cả nhóm.
          </p>
          <div className="hero-actions">
            <a
              href="/plans"
              className="btn-primary"
              onClick={(event) => {
                go(event, '/plans');
              }}
            >
              <span>Bắt đầu lập kế hoạch</span>
              <ArrowUpRightIcon size={17} weight="bold" aria-hidden="true" />
            </a>
            <a
              href="/search"
              className="btn-secondary"
              onClick={(event) => {
                go(event, '/search');
              }}
            >
              Khám phá địa điểm
            </a>
          </div>
        </div>
        <figure className="hero-media">
          <img
            src={saigonPhoto}
            alt="Thành phố lên đèn bên sông Sài Gòn, nhìn từ cầu Ba Son"
            width="1280"
            height="720"
            fetchPriority="high"
          />
          <figcaption>
            <strong>Sông Sài Gòn nhìn từ cầu Ba Son</strong>
            <span>
              <a href="https://commons.wikimedia.org/wiki/File:Saigon_at_Blue_Hour.jpg">
                Radek Kucharski
              </a>
              {' · '}
              <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>
            </span>
          </figcaption>
        </figure>
      </section>

      <section className="home-features" aria-labelledby="features-heading">
        <h2 id="features-heading">Chuẩn bị cho chuyến đi</h2>
        <div className="feature-grid">
          {features.map((feature) => {
            const FeatureIcon = feature.icon;
            return (
              <article key={feature.path} className="feature-card">
                <span className="feature-icon" aria-hidden="true">
                  <FeatureIcon size={22} weight="duotone" aria-hidden="true" />
                </span>
                <h3>{feature.title}</h3>
                <p>{feature.description}</p>
                <a
                  href={feature.path}
                  onClick={(event) => {
                    go(event, feature.path);
                  }}
                >
                  <span>{feature.action}</span>
                  <ArrowRightIcon size={16} weight="bold" aria-hidden="true" />
                </a>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
