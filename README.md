# NEXORA — 대입 진학 정보 사이트

고등학생이 직접 만든 대입 진학 정보 정적 웹사이트입니다.
대학 77곳의 전형·입결 정보, 미디어커뮤니케이션 학과 38건 전수 데이터, 4개 대학(서울시립대·경희대·동국대·국민대) 2027학년도 전형 심층 분석, 진학 분석·관심 대학 비교·모의 계산 기능을 한 페이지에서 제공합니다.

- 서비스 주소: https://nexora-career9.netlify.app/
- 배포: Netlify `nexora-career9` — 이 저장소 `main` 브랜치와 연결되어 자동 배포(Continuous Deployment)

## 구성

| 경로 | 설명 |
| --- | --- |
| `index.html` | 사이트 본체(단일 HTML, 해시 라우팅) |
| `privacy.html`, `terms.html` | 개인정보 처리방침·이용약관(고정 URL) |
| `logos/`, `icons/` | 대학 로고·앱 아이콘 |
| `sw.js`, `manifest.webmanifest`, `offline.html` | 오프라인 지원(PWA) |
| `404.html`, `_headers`, `_redirects`, `robots.txt`, `sitemap.xml`, `og-cover.png` | 호스팅·검색·공유 설정 |
| `archive/` | 이전에 올렸던 초기 작업물(참고용 보관) |

## 배포 설정

정적 사이트이므로 빌드 과정이 없습니다.

- Build command: (없음)
- Publish directory: `.` (저장소 루트)
