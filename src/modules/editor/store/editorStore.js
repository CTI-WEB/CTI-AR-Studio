import { store } from '@core/Store';

// Inicializar estado del editor si no existe
if (!store.get('editorElements')) {
  store.set('editorElements', []);
}
if (!store.get('selectedElementId')) {
  store.set('selectedElementId', null);
}

export const editorActions = {
  addElement: (type, properties = {}) => {
    const elements = store.get('editorElements');
    
    // Propiedades por defecto según el tipo
    let defaultProps = {};
    if (type === 'image') {
      defaultProps = { 
        src: 'https://cdn.jsdelivr.net/gh/hiukim/mind-ar-js@1.2.5/examples/image-tracking/assets/card-example/card.png',
        width: 1, 
        height: 1 
      };
    } else if (type === 'video') {
      defaultProps = { 
        // Video local servido desde public/video/video.mp4
        src: '/video/video.mp4',
        width: 1.6, 
        height: 0.9, 
        autoplay: true, 
        loop: true 
      };
    } else if (type === 'box') {
      defaultProps = { color: '#FF0000' };
    } else if (type === 'text') {
      defaultProps = { value: 'Texto AR', color: '#FFFFFF' };
    }

    const newElement = {
      id: Date.now().toString(),
      type,
      position: { x: 0, y: 0, z: 0.5 },
      scale: { x: 1, y: 1, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      ...defaultProps,
      ...properties
    };

    store.set('editorElements', [...elements, newElement]);
    store.set('selectedElementId', newElement.id);
  },

  updateElement: (id, updates) => {
    const elements = store.get('editorElements');
    const updatedElements = elements.map(el => 
      el.id === id ? { ...el, ...updates } : el
    );
    store.set('editorElements', updatedElements);
  },

  selectElement: (id) => {
    store.set('selectedElementId', id);
  },

  deleteElement: (id) => {
    const elements = store.get('editorElements');
    store.set('editorElements', elements.filter(el => el.id !== id));
    store.set('selectedElementId', null);
  }
};