import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }
  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Unexpected render error' };
  }
  componentDidCatch(error) {
    console.error('OptiPulse UI recovered from error:', error);
  }
  render() {
    if (this.state.hasError) {
      return (
        <div style={{ padding: 32, color: '#e2e8f0', background: '#0a0e17', minHeight: '100vh', fontFamily: 'sans-serif' }}>
          <h2>OptiPulse AI — Auto Recovery</h2>
          <p style={{ color: '#94a3b8' }}>{this.state.message}</p>
          <button
            onClick={() => {
              this.setState({ hasError: false, message: '' });
            }}
            style={{ padding: '8px 16px', background: '#3b82f6', color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
          >
            Recover View
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
