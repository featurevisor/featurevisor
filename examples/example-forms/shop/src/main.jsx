import { createRoot } from 'react-dom/client'
import { FeaturevisorProvider } from '@featurevisor/react'
import { f } from './featurevisor'
import { App } from './App'

createRoot(document.getElementById('root')).render(
  <FeaturevisorProvider instance={f}>
    <App />
  </FeaturevisorProvider>,
)
