export class Store {
  constructor(initialState = {}) {
    this.state = new Proxy(initialState, {
      set: (target, key, value) => {
        const oldValue = target[key];
        target[key] = value;
        if (oldValue !== value) this.notify(key, value, oldValue);
        return true;
      }
    });
    this.subscribers = new Map();
  }
  get(key) { return this.state[key]; }
  set(key, value) { this.state[key] = value; }
  
  // Nuevo método para añadir proyectos
  addProject(project) {
    const currentProjects = this.get('projects');
    this.set('projects', [...currentProjects, project]);
  }

  subscribe(key, callback) {
    if (!this.subscribers.has(key)) this.subscribers.set(key, new Set());
    this.subscribers.get(key).add(callback);
    return () => this.subscribers.get(key).delete(callback);
  }
  notify(key, newValue, oldValue) {
    if (this.subscribers.has(key)) this.subscribers.get(key).forEach(cb => {
      try { cb(newValue, oldValue); } catch (e) { console.error(e); }
    });
  }
}

// Estado inicial con datos de prueba
export const store = new Store({
  theme: localStorage.getItem('cti-ar-theme') || 'light',
  currentRoute: window.location.hash.slice(1) || '/dashboard',
  sidebarOpen: false,
  // Sesión de Supabase Auth (se restaura al cargar la app).
  user: null,
  authInitialized: false,
  projects: [
    { id: 1, name: 'Demo Restaurante', date: '2026-12-10' },
    { id: 2, name: 'Catálogo Inmobiliario', date: '2026-12-12' },
    { id: 3, name: 'Manual Técnico AR', date: '2026-12-14' }
  ]
});