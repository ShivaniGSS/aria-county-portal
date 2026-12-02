// The multi-page portal at #/next/...; the road page at #/road/... stays as it was.
// A road has five pages: Road (what the survey shows), Explore (the photo and the engineer's view with layered tools),
// Forecast (the pavement's condition if no work is done), Cost Estimates (what the work plans spend) and Reports. The old discipline pages (Pavement, Roadside, Sight & curves, Signs & markings) are tools of Explore now.
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { RoadsPage } from '../pages/RoadsPage'
import { SettingsPage } from './pages/Pages'
import { ExplorePage } from './pages/Explore'
import { CostsPage, ForecastPage } from './pages/Forecast'
import { RoadSummaryPage } from './pages/RoadSummary'
import { ReportsPage } from './pages/v2/Reports'
import { BASE, TOOL_FOR, type PageKey } from './Shell'
import '../styles/next.css'

// arriving from the county queue with ?dec=...: the tool and layer that own that kind of item
const TOOL_OF: Record<string, [string, string]> = { sign: ['assets', 'signs'], chk: ['assets', 'signs'], paint: ['assets', 'markings'], iri: ['pavement', 'ride'], ditch: ['plan', 'lows'] }

function RoadIndex() {
  const { roadId } = useParams()
  const { search } = useLocation()
  const q = new URLSearchParams(search)
  const dec = q.get('dec')
  const t = dec ? TOOL_OF[dec.split('-')[0]!] : undefined
  if (!t) { q.delete('dec'); return <Navigate replace to={`${BASE}/road/${roadId}/road${q.toString() ? `?${q}` : ''}`} /> }
  q.set('tool', t[0]); q.set('layer', t[1])
  return <Navigate replace to={`${BASE}/road/${roadId}/explore?${q}`} />
}

/** an old page's link: the same station, on its tool in Explore */
function OldPage({ page }: { page: PageKey }) {
  const { roadId } = useParams()
  const { search } = useLocation()
  const q = new URLSearchParams(search)
  const tool = TOOL_FOR[page]
  if (!tool) return <Navigate replace to={`${BASE}/road/${roadId}/road`} />
  q.set('tool', tool)
  return <Navigate replace to={`${BASE}/road/${roadId}/explore?${q}`} />
}

function RoadPages() {
  const { page } = useParams()
  switch (page as PageKey) {
    case 'road': return <RoadSummaryPage />
    case 'explore': return <ExplorePage />
    case 'forecast': return <ForecastPage />
    case 'costs': return <CostsPage />
    case 'reports': return <ReportsPage />
    case 'overview': case 'pavement': case 'roadside': case 'sight': case 'signs': return <OldPage page={page as PageKey} />
    default: return <Navigate replace to="../road" relative="path" />
  }
}

export function NextRoutes() {
  return (
    <Routes>
      <Route index element={<RoadsPage base={BASE} />} />
      <Route path="settings" element={<SettingsPage />} />
      <Route path="road/:roadId" element={<RoadIndex />} />
      <Route path="road/:roadId/:page" element={<RoadPages />} />
      <Route path="*" element={<RoadsPage base={BASE} />} />
    </Routes>
  )
}
