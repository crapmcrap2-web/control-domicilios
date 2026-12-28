const firebaseConfig = {
    apiKey: "AIzaSyAwBOJMArcSNeYX3-aZLll0i1bmKhEyIZs",
    authDomain: "control-domicilios.firebaseapp.com",
    projectId: "control-domicilios",
    storageBucket: "control-domicilios.firebasestorage.app",
    messagingSenderId: "553515813936",
    appId: "1:553515813936:web:f1f8a35ea50d12e8e6f1f5",
    measurementId: "G-DX3ZBMWE5V"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();
const auth = typeof firebase.auth === 'function' ? firebase.auth() : null;

let persistenciaActiva = false;
db.enablePersistence({ synchronizeTabs: true })
    .then(() => {
        persistenciaActiva = true;
    })
    .catch((err) => {
        console.warn('Persistencia offline no disponible:', err.code);
    });
