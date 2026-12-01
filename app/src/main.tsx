import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { RoadsPage } from './pages/RoadsPage'
import { NextRoutes } from './next/NextRoutes'
import { RatingProvider } from './state/rating'
import './styles/tokens.css'
import './styles/base.css'
import './styles/ui.css'
import './styles/shell.css'
import './styles/pages.css'
import './styles/theme.css'

/** the old road page (it counted stains as patches and drew withheld ruts as 0) now opens the current one */
function OldRoad() {
  const { roadId } = useParams(), { search } = useLocation()
  return <Navigate to={`/next/road/${roadId}/explore${search}`} replace />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <RatingProvider>
      <HashRouter>
        <Routes>
          <Route path="/" element={<RoadsPage />} />
          <Route path="/road/:roadId" element={<OldRoad />} />
          <Route path="/next/*" element={<NextRoutes />} />
          <Route path="*" element={<RoadsPage />} />
        </Routes>
      </HashRouter>
    </RatingProvider>
  </StrictMode>,
)
