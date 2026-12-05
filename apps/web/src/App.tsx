import { AuthProvider } from './auth/AuthProvider.js';
import { Layout } from './components/Layout.js';
import { HomePage } from './pages/HomePage.js';

export function App() {
  return (
    <AuthProvider>
      <Layout>
        <HomePage />
      </Layout>
    </AuthProvider>
  );
}
