import { store } from '@core/Store';

// Inicializamos el estado del editor dentro del store global
store.set('editorElements', []); // Lista de objetos en la escena
store.set('selectedElementId', null); // ID del elemento actualmente seleccionado

export const editorActions = {
  addElement: (type, properties = {}) => {
    const elements = store.get('editorElements');
    const newElement = {
      id: Date.now().toString(), // ID único simple
      type, // 'text', 'image', 'box', 'video'
      position: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
      rotation: { x: 0, y: 0, z: 0 },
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