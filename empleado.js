const CONFIG_DEFAULT = {
    nombreApp: 'Control de Domicilios',
    sedes: ['Minorista', 'Santa Gema', 'Caldas', 'Envigado', 'Vegas'],
    avisoGlobal: '',
    permitirRetro: 'si',
    minutosAlmuerzo: 60,
    prefijos: [{ codigo: 'FLD-000', etiqueta: 'Envigado' }]
};

const KEY_PREFIJO_EMPLEADO = 'prefijoEmpleadoSeleccionado';
const KEY_COLA_OFFLINE = 'colaPedidosOffline';
const TEMAS = ['combinado', 'claro', 'oscuro'];
const ICONOS_TEMA = { combinado: '✨', claro: '☀️', oscuro: '🌙' };
const COLOR_TEMA = { combinado: '#0F172A', claro: '#F1F5F9', oscuro: '#0B0F19' };

let configGlobal = clonarConfig(CONFIG_DEFAULT);
let empleadosDB = [];
let domiciliosDB = [];
let empleadoActivo = leerJSONSeguro('empleadoActivo', null);

let audioCtx = null;
let intervaloRelojAlmuerzo = null;
let intervaloSonidoAlarma = null;
let alarmasSilenciadas = new Set();
let notificacionesEnviadas = new Set();
let sincronizandoCola = false;
let guardandoAhora = false;
let timerPreviewEmp = null;

function clonarConfig(cfg) {
    return {
        nombreApp: cfg.nombreApp,
        sedes: Array.isArray(cfg.sedes) ? [...cfg.sedes] : [...CONFIG_DEFAULT.sedes],
        avisoGlobal: cfg.avisoGlobal || '',
        permitirRetro: cfg.permitirRetro === 'no' ? 'no' : 'si',
        minutosAlmuerzo: Math.min(180, Math.max(5, Number(cfg.minutosAlmuerzo) || 60)),
        prefijos: Array.isArray(cfg.prefijos)
            ? cfg.prefijos.map(p => ({ codigo: String(p.codigo || ''), etiqueta: String(p.etiqueta || '') }))
            : CONFIG_DEFAULT.prefijos.map(p => ({ ...p }))
    };
}

function leerJSONSeguro(clave, fallback) {
    try {
        const raw = localStorage.getItem(clave);
        return raw ? JSON.parse(raw) : fallback;
    } catch {
        return fallback;
    }
}

function escaparHTML(valor) {
    return String(valor ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function escaparJS(valor) {
    return String(valor ?? '')
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/"/g, '&quot;');
}

function obtenerFechaLocal() {
    const d = new Date();
    d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
    return d.toISOString().split('T')[0];
}

function obtenerHoraLocal() {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function formatearHoraPedido(pedido) {
    if (pedido.hora) return pedido.hora;
    if (pedido.fechaExacta && pedido.fechaExacta.includes(' ')) {
        return pedido.fechaExacta.split(' ').slice(1).join(' ');
    }
    return '';
}

function obtenerOrdenMs(d) {
    if (d.creadoMs) return Number(d.creadoMs);
    if (d.timestamp && typeof d.timestamp.toMillis === 'function') return d.timestamp.toMillis();
    const horaRaw = formatearHoraPedido(d);
    const horaValida = /^\d{2}:\d{2}$/.test(horaRaw) ? horaRaw : '00:00';
    const parsed = Date.parse(`${d.fecha || '1970-01-01'}T${horaValida}:00`);
    return Number.isNaN(parsed) ? 0 : parsed;
}

function formatearDuracion(ms) {
    const negativo = ms < 0;
    const totalSeg = Math.floor(Math.abs(ms) / 1000);
    const min = Math.floor(totalSeg / 60);
    const seg = totalSeg % 60;
    const texto = `${String(min).padStart(2, '0')}:${String(seg).padStart(2, '0')}`;
    return negativo ? `+${texto}` : texto;
}

function normalizarPrefijoCodigo(codigo) {
    return String(codigo || '').trim().replace(/\s+/g, '').toUpperCase();
}

function construirFacturaCompleta(rawInput, prefijoSeleccionado) {
    const limpio = String(rawInput || '').trim().replace(/\s+/g, '').toUpperCase();
    if (!limpio) return '';

    const codigosOrdenados = configGlobal.prefijos
        .map(p => normalizarPrefijoCodigo(p.codigo))
        .filter(Boolean)
        .sort((a, b) => b.length - a.length);

    if (codigosOrdenados.some(c => limpio.startsWith(c))) {
        return limpio;
    }

    const pref = normalizarPrefijoCodigo(prefijoSeleccionado);
    return pref ? `${pref}${limpio}` : limpio;
}

function mostrarMensaje(idElemento, texto, esAlerta = false, duracionMs = 2600) {
    const el = document.getElementById(idElemento);
    if (!el) return;
    el.textContent = texto;
    el.classList.toggle('es-alerta', Boolean(esAlerta));
    el.classList.remove('oculto');
    if (el._timerId) clearTimeout(el._timerId);
    el._timerId = setTimeout(() => {
        el.classList.add('oculto');
        el.classList.remove('es-alerta');
    }, duracionMs);
}

function toggleObservacionNovedad(idSelect, idBloque) {
    const sel = document.getElementById(idSelect);
    const bloque = document.getElementById(idBloque);
    if (!sel || !bloque) return;
    bloque.classList.toggle('oculto', sel.value !== 'Novedad');
}

function programarPreviewEmpleado() {
    if (timerPreviewEmp) clearTimeout(timerPreviewEmp);
    timerPreviewEmp = setTimeout(actualizarPreviewYDuplicado, 180);
}

// --- COLA OFFLINE EN LOCALSTORAGE ---
function leerColaOffline() {
    return leerJSONSeguro(KEY_COLA_OFFLINE, []);
}

function guardarEnColaOffline(id, datos) {
    const cola = leerColaOffline();
    if (!cola.some(item => item.id === id)) {
        cola.push({ id, datos, intentos: 0 });
        localStorage.setItem(KEY_COLA_OFFLINE, JSON.stringify(cola));
    }
    pintarBannerSincronizacion();
}

function quitarDeColaOffline(id) {
    const cola = leerColaOffline();
    const filtrada = cola.filter(item => item.id !== id);
    if (filtrada.length !== cola.length) {
        localStorage.setItem(KEY_COLA_OFFLINE, JSON.stringify(filtrada));
        pintarBannerSincronizacion();
    }
}

function obtenerPedidosConRespaldo() {
    const idsEnDB = new Set(domiciliosDB.map(d => d.id));
    const firmasEnDB = new Set(
        domiciliosDB.map(d => `${d.cedula || ''}|${d.factura || ''}|${d.creadoMs || ''}`)
    );
    const extras = leerColaOffline()
        .filter(item => {
            if (idsEnDB.has(item.id)) return false;
            const firma = `${item.datos?.cedula || ''}|${item.datos?.factura || ''}|${item.datos?.creadoMs || ''}`;
            return !item.datos?.creadoMs || !firmasEnDB.has(firma);
        })
        .map(item => ({ id: item.id, ...item.datos, _pendiente: true, _soloLocal: true }));
    return [...extras, ...domiciliosDB]
        .filter(d => !d.anulado)
        .sort((a, b) => obtenerOrdenMs(b) - obtenerOrdenMs(a));
}

function pintarBannerSincronizacion() {
    const el = document.getElementById('banner-sync');
    if (!el) return;
    const pendientes = leerColaOffline().length;
    if (!navigator.onLine) {
        el.innerHTML = `📡 Sin señal.${pendientes > 0 ? ` <strong>${pendientes} pedido(s)</strong> guardado(s) en el celular; se subirán solos.` : ' Puedes seguir registrando.'}`;
        el.classList.remove('oculto');
    } else if (pendientes > 0) {
        el.innerHTML = `⏳ <strong>${pendientes} pedido(s)</strong> pendiente(s) por subir. <button type="button" onclick="sincronizarColaOffline()" style="margin-left:6px; padding:4px 8px; border-radius:6px; border:none; background:#92400E; color:#fff; font-weight:700; cursor:pointer;">Reintentar</button>`;
        el.classList.remove('oculto');
    } else {
        el.classList.add('oculto');
    }
}

async function sincronizarColaOffline() {
    if (sincronizandoCola || !navigator.onLine) return;
    const cola = leerColaOffline();
    if (cola.length === 0) return;

    sincronizandoCola = true;
    try {
        for (const item of cola) {
            const yaConfirmado = domiciliosDB.some(d => d.id === item.id && !d._pendiente);
            if (yaConfirmado) {
                quitarDeColaOffline(item.id);
                continue;
            }
            try {
                await db.collection('domicilios').doc(item.id).set({
                    ...item.datos,
                    timestamp: firebase.firestore.FieldValue.serverTimestamp()
                });
                quitarDeColaOffline(item.id);
            } catch (err) {
                console.warn('Reintento fallido para', item.id, err.code);
            }
        }
    } finally {
        sincronizandoCola = false;
        pintarBannerSincronizacion();
    }
}

// --- ARRANQUE ---
document.addEventListener('DOMContentLoaded', () => {
    const temaGuardado = localStorage.getItem('temaVisual') || 'combinado';
    aplicarTemaVisual(TEMAS.includes(temaGuardado) ? temaGuardado : 'combinado');

    const filtroFecha = document.getElementById('filtro-fecha-empleado');
    if (filtroFecha) filtroFecha.value = obtenerFechaLocal();

    aplicarConfiguracionUI();
    verificarEstadoEmpleado();
    pintarBannerSincronizacion();

    db.collection('configuracion').doc('general').onSnapshot((doc) => {
        if (doc.exists) {
            const data = doc.data() || {};
            let prefijosLeidos = [];
            if (Array.isArray(data.prefijos)) {
                prefijosLeidos = data.prefijos
                    .map(p => ({ codigo: normalizarPrefijoCodigo(p.codigo), etiqueta: String(p.etiqueta || '').trim() }))
                    .filter(p => p.codigo);
            } else if (data.prefijoFactura) {
                prefijosLeidos = [{ codigo: normalizarPrefijoCodigo(data.prefijoFactura), etiqueta: 'Principal' }];
            } else {
                prefijosLeidos = CONFIG_DEFAULT.prefijos.map(p => ({ ...p }));
            }

            const sedesLeidas = Array.isArray(data.sedes) && data.sedes.length > 0
                ? data.sedes.map(s => String(s).trim()).filter(Boolean)
                : [...CONFIG_DEFAULT.sedes];

            configGlobal = clonarConfig({
                nombreApp: data.nombreApp || CONFIG_DEFAULT.nombreApp,
                sedes: sedesLeidas,
                avisoGlobal: data.avisoGlobal || '',
                permitirRetro: data.permitirRetro === 'no' ? 'no' : 'si',
                minutosAlmuerzo: Number(data.minutosAlmuerzo) || 60,
                prefijos: prefijosLeidos
            });
        } else {
            configGlobal = clonarConfig(CONFIG_DEFAULT);
        }

        aplicarConfiguracionUI();
        actualizarPreviewYDuplicado();
        evaluarAlmuerzoEmpleado();
    }, (err) => console.error('Error leyendo configuración:', err));

    db.collection('empleados').onSnapshot((snapshot) => {
        empleadosDB = [];
        snapshot.forEach((doc) => {
            empleadosDB.push({ ...doc.data(), cedula: String(doc.data().cedula || doc.id) });
        });

        if (empleadoActivo) {
            const actualizado = empleadosDB.find(emp => emp.cedula === String(empleadoActivo.cedula));
            if (actualizado) {
                empleadoActivo = actualizado;
                localStorage.setItem('empleadoActivo', JSON.stringify(empleadoActivo));
            }
        }

        verificarEstadoEmpleado();
        evaluarAlmuerzoEmpleado();
    }, (err) => console.error('Error leyendo empleados:', err));

    db.collection('domicilios').onSnapshot({ includeMetadataChanges: true }, (snapshot) => {
        domiciliosDB = [];
        snapshot.forEach((doc) => {
            const data = doc.data({ serverTimestamps: 'estimate' }) || {};
            domiciliosDB.push({
                id: doc.id,
                ...data,
                _pendiente: Boolean(doc.metadata.hasPendingWrites)
            });
            if (!doc.metadata.hasPendingWrites) {
                quitarDeColaOffline(doc.id);
            }
        });

        domiciliosDB.sort((a, b) => obtenerOrdenMs(b) - obtenerOrdenMs(a));
        actualizarContadoresEmpleado();
        cargarPedidosDelDia();
        actualizarPreviewYDuplicado();
        pintarBannerSincronizacion();
    }, (err) => {
        console.error('Error leyendo domicilios:', err);
        mostrarMensaje('mensaje-exito-domicilio', `⚠️ Error de lectura (${err.code || 'red'}). Tus envíos nuevos quedan en el celular.`, true, 4000);
    });

    intervaloRelojAlmuerzo = setInterval(evaluarAlmuerzoEmpleado, 1000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) evaluarAlmuerzoEmpleado();
    });
    window.addEventListener('online', () => {
        pintarBannerSincronizacion();
        sincronizarColaOffline();
    });
    window.addEventListener('offline', pintarBannerSincronizacion);

    sincronizarColaOffline();
});

// --- TEMA VISUAL ---
function aplicarTemaVisual(tema) {
    document.documentElement.setAttribute('data-tema', tema);
    localStorage.setItem('temaVisual', tema);
    const btn = document.getElementById('btn-tema-header');
    if (btn) {
        btn.textContent = ICONOS_TEMA[tema] || '✨';
        btn.title = `Tema: ${tema} (toca para cambiar)`;
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', COLOR_TEMA[tema] || '#0F172A');
}

function ciclarTemaVisual() {
    const actual = document.documentElement.getAttribute('data-tema') || 'combinado';
    const siguiente = TEMAS[(TEMAS.indexOf(actual) + 1) % TEMAS.length];
    aplicarTemaVisual(siguiente);
}

// --- SUBVISTAS DEL EMPLEADO ---
function cambiarSubVistaEmpleado(panel) {
    const pReg = document.getElementById('panel-emp-registrar');
    const pPed = document.getElementById('panel-emp-pedidos');
    const bReg = document.getElementById('btn-emp-registrar');
    const bPed = document.getElementById('btn-emp-pedidos');

    if (panel === 'pedidos') {
        pReg.classList.add('oculto');
        pPed.classList.remove('oculto');
        bReg.classList.remove('activo');
        bPed.classList.add('activo');
        cargarPedidosDelDia();
    } else {
        pPed.classList.add('oculto');
        pReg.classList.remove('oculto');
        bPed.classList.remove('activo');
        bReg.classList.add('activo');
    }
}

// --- CONFIGURACIÓN Y PREFIJOS ---
function aplicarConfiguracionUI() {
    const nombre = configGlobal.nombreApp || CONFIG_DEFAULT.nombreApp;
    document.title = nombre;
    const h1 = document.getElementById('titulo-app-header');
    if (h1) h1.textContent = nombre;

    const bannerAviso = document.getElementById('banner-aviso-global');
    if (bannerAviso) {
        const aviso = (configGlobal.avisoGlobal || '').trim();
        if (aviso) {
            bannerAviso.textContent = `📢 ${aviso}`;
            bannerAviso.classList.remove('oculto');
        } else {
            bannerAviso.classList.add('oculto');
        }
    }

    const bloqueRetro = document.getElementById('bloque-fecha-hora-retro');
    if (bloqueRetro) {
        bloqueRetro.classList.toggle('oculto', configGlobal.permitirRetro !== 'si');
    }

    poblarSelectPrefijos();
}

function poblarSelectPrefijos() {
    const select = document.getElementById('prefijo-domicilio');
    if (!select) return;

    const guardado = localStorage.getItem(KEY_PREFIJO_EMPLEADO);
    const codigos = configGlobal.prefijos.map(p => normalizarPrefijoCodigo(p.codigo));

    let html = configGlobal.prefijos.map(p => {
        const cod = normalizarPrefijoCodigo(p.codigo);
        const texto = p.etiqueta ? `${cod} · ${p.etiqueta}` : cod;
        return `<option value="${escaparHTML(cod)}">${escaparHTML(texto)}</option>`;
    }).join('');
    html += '<option value="">Sin prefijo</option>';
    select.innerHTML = html;

    if (guardado !== null && (guardado === '' || codigos.includes(guardado))) {
        select.value = guardado;
    } else if (codigos.length > 0) {
        select.value = codigos[0];
        localStorage.setItem(KEY_PREFIJO_EMPLEADO, codigos[0]);
    } else {
        select.value = '';
    }
}

function alCambiarPrefijoEmpleado() {
    const select = document.getElementById('prefijo-domicilio');
    if (!select) return;
    localStorage.setItem(KEY_PREFIJO_EMPLEADO, select.value);
    actualizarPreviewYDuplicado();
}

// --- SESIÓN ---
function identificarEmpleado() {
    const cedula = document.getElementById('cedula-domicilio').value.trim();
    const empleado = empleadosDB.find(emp => String(emp.cedula) === cedula);
    if (empleado) {
        empleadoActivo = empleado;
        localStorage.setItem('empleadoActivo', JSON.stringify(empleadoActivo));
        verificarEstadoEmpleado();
        evaluarAlmuerzoEmpleado();
    } else {
        alert('Cédula no encontrada. Pide al administrador que te registre.');
    }
}

function verificarEstadoEmpleado() {
    const loginSec = document.getElementById('seccion-login-empleado');
    const regSec = document.getElementById('seccion-registro-factura');
    const navInf = document.getElementById('bottom-nav-empleado');
    if (!loginSec || !regSec || !navInf) return;

    if (empleadoActivo) {
        document.getElementById('nombre-activo').textContent = `${empleadoActivo.nombres} ${empleadoActivo.apellidos}`;
        document.getElementById('sede-activa').textContent = empleadoActivo.sede;
        document.getElementById('avatar-display').textContent = empleadoActivo.avatar || '👤';
        loginSec.classList.add('oculto');
        regSec.classList.remove('oculto');
        navInf.classList.remove('oculto');
        actualizarContadoresEmpleado();
        cargarPedidosDelDia();
    } else {
        loginSec.classList.remove('oculto');
        regSec.classList.add('oculto');
        navInf.classList.add('oculto');
        document.getElementById('banner-almuerzo-empleado').classList.add('oculto');
        document.getElementById('banner-alarma-global').classList.add('oculto');
        const inputCedula = document.getElementById('cedula-domicilio');
        if (inputCedula) inputCedula.value = '';
    }
}

function cambiarEmpleado() {
    empleadoActivo = null;
    localStorage.removeItem('empleadoActivo');
    detenerSonidoAlarma();
    verificarEstadoEmpleado();
}

// --- REGISTRO Y DUPLICADOS ---
function buscarCoincidenciasDia(factura, fecha) {
    const key = factura.toLowerCase();
    return obtenerPedidosConRespaldo().filter(d => String(d.factura || '').toLowerCase() === key && d.fecha === fecha);
}

function describirCoincidencias(coincidencias, cedulaPropia) {
    const cedulasPrevias = [...new Set(coincidencias.map(d => String(d.cedula)))];
    const mismo = cedulasPrevias.includes(String(cedulaPropia));
    const otros = cedulasPrevias
        .filter(c => c !== String(cedulaPropia))
        .map(c => {
            const emp = empleadosDB.find(e => String(e.cedula) === c);
            return emp ? `${emp.nombres} ${emp.apellidos}` : `CC ${c}`;
        });

    if (mismo && otros.length > 0) {
        return `Ya la registraste tú y ${otros.join(', ')} (${coincidencias.length}x ese día). Se guardará igual.`;
    }
    if (mismo) {
        return `Ya la registraste hoy (${coincidencias.length}x). Escoge motivo si es segundo viaje.`;
    }
    return `Ya la registró ${otros.join(', ') || 'otro compañero'}. Se guardará igual (posible apoyo).`;
}

function actualizarPreviewYDuplicado() {
    const previewEl = document.getElementById('preview-factura-empleado');
    const alertaEl = document.getElementById('alerta-duplicado-empleado');
    if (!previewEl || !alertaEl) return;

    const raw = document.getElementById('factura')?.value || '';
    const prefijo = document.getElementById('prefijo-domicilio')?.value || '';
    const fechaRetro = configGlobal.permitirRetro === 'si' ? (document.getElementById('input-fecha-retro')?.value || '') : '';
    const fecha = fechaRetro || obtenerFechaLocal();

    const factura = construirFacturaCompleta(raw, prefijo);
    if (!factura) {
        previewEl.classList.add('oculto');
        alertaEl.classList.add('oculto');
        return;
    }

    previewEl.innerHTML = `Se guardará como: <strong>${escaparHTML(factura)}</strong> (${escaparHTML(fecha)})`;
    previewEl.classList.remove('oculto');

    const coincidencias = buscarCoincidenciasDia(factura, fecha);
    if (coincidencias.length > 0 && empleadoActivo) {
        alertaEl.textContent = `⚠️ ${describirCoincidencias(coincidencias, empleadoActivo.cedula)}`;
        alertaEl.classList.remove('oculto');
    } else {
        alertaEl.classList.add('oculto');
    }
}

function guardarDomicilio(event) {
    event.preventDefault();
    if (guardandoAhora) return;
    if (!empleadoActivo) return alert('Primero inicia turno con tu cédula.');

    const facturaInput = document.getElementById('factura');
    const btnSubmit = event.target.querySelector('button[type="submit"]');
    const prefijo = document.getElementById('prefijo-domicilio').value;
    const factura = construirFacturaCompleta(facturaInput.value, prefijo);
    if (!factura) return;

    const estadoPedido = document.getElementById('estado-pedido').value;
    const motivo = document.getElementById('motivo-domicilio').value;
    const observacion = estadoPedido === 'Novedad' ? (document.getElementById('observacion-novedad')?.value.trim() || '') : '';
    const valorCobroRaw = document.getElementById('valor-cobro')?.value;
    const valorCobroNum = valorCobroRaw === '' || valorCobroRaw == null ? null : Number(valorCobroRaw);
    if (valorCobroNum !== null && (!Number.isFinite(valorCobroNum) || valorCobroNum < 0)) {
        alert('Ingresa un valor de cobro válido.');
        return;
    }
    const valorCobro = valorCobroNum;
    const metodoPago = document.getElementById('metodo-pago')?.value || '';
    if (valorCobro !== null && valorCobro > 0 && !metodoPago) {
        alert('Selecciona el método de pago para el valor cobrado.');
        return;
    }

    const fechaRetro = configGlobal.permitirRetro === 'si' ? document.getElementById('input-fecha-retro').value : '';
    const horaRetro = configGlobal.permitirRetro === 'si' ? document.getElementById('input-hora-retro').value : '';

    const fechaFinalStr = fechaRetro || obtenerFechaLocal();
    const horaFinalStr = horaRetro || obtenerHoraLocal();
    const coincidencias = buscarCoincidenciasDia(factura, fechaFinalStr);
    const docId = db.collection('domicilios').doc().id;

    const datosPlano = {
        cedula: String(empleadoActivo.cedula),
        factura,
        prefijo: normalizarPrefijoCodigo(prefijo),
        estado: estadoPedido,
        motivo,
        observacion,
        valorCobro,
        metodoPago,
        anulado: false,
        origen: 'Empleado',
        registradoPor: String(empleadoActivo.cedula),
        sede: empleadoActivo.sede,
        fechaExacta: `${fechaFinalStr} ${horaFinalStr}`,
        fecha: fechaFinalStr,
        hora: horaFinalStr,
        mes: fechaFinalStr.substring(0, 7),
        creadoMs: Date.now()
    };

    guardandoAhora = true;
    if (btnSubmit) {
        btnSubmit.disabled = true;
        btnSubmit.textContent = '⏳ Guardando...';
    }

    guardarEnColaOffline(docId, datosPlano);

    facturaInput.value = '';
    document.getElementById('estado-pedido').value = 'Entregado';
    document.getElementById('motivo-domicilio').value = '';
    document.getElementById('observacion-novedad').value = '';
    document.getElementById('bloque-obs-novedad').classList.add('oculto');
    document.getElementById('valor-cobro').value = '';
    document.getElementById('metodo-pago').value = '';
    actualizarPreviewYDuplicado();
    actualizarContadoresEmpleado();
    cargarPedidosDelDia();

    let confirmado = false;
    const timerLento = setTimeout(() => {
        if (!confirmado) {
            mostrarMensaje('mensaje-exito-domicilio', `⏳ ${factura} guardada en el celular. Se subirá cuando vuelva la señal.`, true, 3500);
        }
    }, 1500);

    db.collection('domicilios').doc(docId).set({
        ...datosPlano,
        timestamp: firebase.firestore.FieldValue.serverTimestamp()
    }).then(() => {
        confirmado = true;
        clearTimeout(timerLento);
        quitarDeColaOffline(docId);
        const texto = coincidencias.length > 0
            ? `⚠️ ${factura} subida a la nube (repetida ese día).`
            : `✅ ${factura} guardada en la nube.`;
        mostrarMensaje('mensaje-exito-domicilio', texto, coincidencias.length > 0, 2600);
    }).catch((err) => {
        confirmado = true;
        clearTimeout(timerLento);
        console.error('Fallo al subir pedido:', err);
        mostrarMensaje('mensaje-exito-domicilio', `⚠️ ${factura} quedó guardada en el celular (${err.code || 'sin señal'}). Toca Reintentar.`, true, 4500);
    }).finally(() => {
        guardandoAhora = false;
        if (btnSubmit) {
            btnSubmit.disabled = false;
            btnSubmit.textContent = '🚀 Registrar Pedido';
        }
        pintarBannerSincronizacion();
    });
}

function actualizarEstado(idPedido, nuevoEstado) {
    const updateData = { estado: nuevoEstado };
    if (nuevoEstado === 'Novedad') {
        const obs = prompt('Observación corta de la novedad (opcional):', '');
        if (obs !== null && obs.trim() !== '') {
            updateData.observacion = obs.trim();
        }
    }
    db.collection('domicilios').doc(idPedido).update(updateData)
        .catch(err => alert('No se pudo actualizar el estado: ' + err.message));
}

function editarFacturaEmpleado(idPedido) {
    const pedido = obtenerPedidosConRespaldo().find(p => p.id === idPedido);
    if (!pedido) return;
    const nueva = prompt('Corregir número de factura:', pedido.factura || '');
    if (nueva === null) return;
    const limpio = nueva.trim().replace(/\s+/g, '').toUpperCase();
    if (!limpio) return alert('El número de factura no puede quedar vacío.');

    db.collection('domicilios').doc(idPedido).update({ factura: limpio })
        .catch(err => alert('No se pudo editar la factura: ' + err.message));
}

function actualizarContadoresEmpleado() {
    if (!empleadoActivo) return;
    const hoy = obtenerFechaLocal();
    const mesActual = hoy.substring(0, 7);
    const pedidos = obtenerPedidosConRespaldo();
    const totalHoy = pedidos.filter(d => String(d.cedula) === String(empleadoActivo.cedula) && d.fecha === hoy).length;
    const totalMes = pedidos.filter(d => String(d.cedula) === String(empleadoActivo.cedula) && d.mes === mesActual).length;
    document.getElementById('total-hoy').textContent = String(totalHoy);
    document.getElementById('total-mes').textContent = String(totalMes);
}

function cargarPedidosDelDia() {
    if (!empleadoActivo) return;
    const fechaSel = document.getElementById('filtro-fecha-empleado').value || obtenerFechaLocal();
    const tbody = document.getElementById('lista-pedidos-dia');
    const contador = document.getElementById('contador-tab-pedidos');
    if (!tbody) return;

    const pedidos = obtenerPedidosConRespaldo().filter(d => String(d.cedula) === String(empleadoActivo.cedula) && d.fecha === fechaSel);
    if (contador) contador.textContent = String(pedidos.length);

    if (pedidos.length === 0) {
        tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--text-muted); padding:18px;">No hay pedidos en esta fecha.</td></tr>';
        return;
    }

    tbody.innerHTML = pedidos.map(p => {
        const coincidencias = buscarCoincidenciasDia(String(p.factura || ''), p.fecha);
        const badgeDup = coincidencias.length > 1 ? `<span class="badge-mini badge-dup">⚠️ ${coincidencias.length}x</span>` : '';
        const badgeMotivo = p.motivo ? `<span class="badge-mini badge-motivo">${escaparHTML(p.motivo)}</span>` : '';
        const badgeOrigen = p.origen === 'Admin' ? '<span class="badge-mini badge-origen">Admin</span>' : '';
        const badgeSync = p._pendiente
            ? '<span class="badge-mini badge-compartida">⏳ Sin subir</span>'
            : '<span style="color:#059669; font-size:10px; font-weight:700; margin-left:4px;">☁️</span>';
        const txtObs = p.observacion ? `<br><small style="color:#B45309;">📝 ${escaparHTML(p.observacion)}</small>` : '';
        const txtCobro = (p.valorCobro !== null && p.valorCobro !== undefined && p.valorCobro !== '')
            ? `<br><small style="color:#059669; font-weight:600;">$${Number(p.valorCobro).toLocaleString('es-CO')} ${p.metodoPago ? '· ' + escaparHTML(p.metodoPago) : ''}</small>`
            : '';
        const estiloFila = coincidencias.length > 1 ? 'background-color: rgba(239, 68, 68, 0.08);' : '';
        const idEsc = escaparJS(p.id);

        return `<tr style="${estiloFila}">
            <td>
                <strong>${escaparHTML(p.factura)}</strong>${badgeSync}${badgeDup}${badgeOrigen}${badgeMotivo}
                <br><small style="color:var(--text-muted);">${escaparHTML(formatearHoraPedido(p))}</small>${txtObs}${txtCobro}
            </td>
            <td>
                <select onchange="actualizarEstado('${idEsc}', this.value)" style="padding:6px; border-radius:8px; border:1px solid var(--borde);">
                    <option value="Entregado" ${p.estado === 'Entregado' ? 'selected' : ''}>✅ Entregado</option>
                    <option value="En ruta" ${p.estado === 'En ruta' ? 'selected' : ''}>🛵 En ruta</option>
                    <option value="Novedad" ${p.estado === 'Novedad' ? 'selected' : ''}>⚠️ Novedad</option>
                </select>
            </td>
            <td>
                ${p._soloLocal ? '<span style="font-size:11px; color:var(--text-muted);">—</span>' : `<button type="button" class="btn-accion-sm" style="background:rgba(37,99,235,0.12); color:var(--primario);" onclick="editarFacturaEmpleado('${idEsc}')" title="Editar número de factura">✏️</button>`}
            </td>
        </tr>`;
    }).join('');
}

// --- ALMUERZO Y ALERTAS ---
function calcularEstadoAlmuerzo(emp, ahoraMs) {
    const duracionMin = Number(emp.almuerzoDuracionMin || configGlobal.minutosAlmuerzo) || 60;
    const totalMs = duracionMin * 60 * 1000;
    const transcurridoMs = Math.max(0, ahoraMs - Number(emp.almuerzoInicioMs));
    const restanteMs = totalMs - transcurridoMs;
    const porcentaje = Math.min(100, Math.max(0, (transcurridoMs / totalMs) * 100));

    let estado = 'activo';
    if (restanteMs <= 0) estado = 'vencido';
    else if (restanteMs <= 5 * 60 * 1000) estado = 'por-vencer';

    return {
        duracionMin,
        restanteMs,
        porcentaje,
        estado,
        clave: `${emp.cedula}_${emp.almuerzoInicioMs}`
    };
}

function evaluarAlmuerzoEmpleado() {
    const bannerEmp = document.getElementById('banner-almuerzo-empleado');
    const bannerGlobal = document.getElementById('banner-alarma-global');
    if (!bannerEmp || !bannerGlobal) return;

    if (!empleadoActivo || !empleadoActivo.enAlmuerzo || !empleadoActivo.almuerzoInicioMs) {
        bannerEmp.classList.add('oculto');
        bannerGlobal.classList.add('oculto');
        detenerSonidoAlarma();
        return;
    }

    const info = calcularEstadoAlmuerzo(empleadoActivo, Date.now());
    bannerEmp.classList.remove('oculto', 'por-vencer', 'vencido');
    if (info.estado !== 'activo') bannerEmp.classList.add(info.estado);

    document.getElementById('almuerzo-emp-tiempo').textContent = formatearDuracion(info.restanteMs);
    document.getElementById('almuerzo-emp-barra').style.width = `${info.porcentaje}%`;
    document.getElementById('almuerzo-emp-detalle').textContent = `Inicio: ${empleadoActivo.almuerzoInicioHora || '--:--'} · Límite: ${info.duracionMin} min`;

    const estadoEl = document.getElementById('almuerzo-emp-estado');
    const btnSilenciarMini = document.getElementById('btn-silenciar-emp');

    if (info.estado === 'vencido') {
        estadoEl.textContent = '⏰ ¡Tu hora de almuerzo se cumplió!';
        const silenciada = alarmasSilenciadas.has(info.clave);
        btnSilenciarMini.classList.toggle('oculto', silenciada);

        if (!silenciada) {
            document.getElementById('texto-alarma-global').textContent = `⏰ ${empleadoActivo.nombres}, ya se cumplió tu hora de almuerzo.`;
            bannerGlobal.classList.remove('oculto');
            iniciarSonidoAlarma();

            if ('Notification' in window && Notification.permission === 'granted' && !notificacionesEnviadas.has(info.clave)) {
                notificacionesEnviadas.add(info.clave);
                try {
                    new Notification('⏰ Tiempo de almuerzo cumplido', {
                        body: `${empleadoActivo.nombres}, tu tiempo de alimentación ya terminó.`
                    });
                } catch {}
            }
        } else {
            bannerGlobal.classList.add('oculto');
            detenerSonidoAlarma();
        }
    } else if (info.estado === 'por-vencer') {
        estadoEl.textContent = '⚠️ Te quedan menos de 5 minutos';
        btnSilenciarMini.classList.add('oculto');
        bannerGlobal.classList.add('oculto');
        detenerSonidoAlarma();
    } else {
        estadoEl.textContent = '🍽️ En horario de almuerzo';
        btnSilenciarMini.classList.add('oculto');
        bannerGlobal.classList.add('oculto');
        detenerSonidoAlarma();
    }
}

function silenciarAlarmasActivas() {
    if (empleadoActivo && empleadoActivo.enAlmuerzo && empleadoActivo.almuerzoInicioMs) {
        const info = calcularEstadoAlmuerzo(empleadoActivo, Date.now());
        if (info.estado === 'vencido') alarmasSilenciadas.add(info.clave);
    }
    detenerSonidoAlarma();
    evaluarAlmuerzoEmpleado();
}

function asegurarAudioContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
}

function reproducirTono(frecuencia, duracionSeg, delaySeg = 0, volumen = 0.22) {
    const ctx = asegurarAudioContext();
    if (!ctx) return;
    try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(frecuencia, ctx.currentTime + delaySeg);
        gain.gain.setValueAtTime(0.001, ctx.currentTime + delaySeg);
        gain.gain.exponentialRampToValueAtTime(volumen, ctx.currentTime + delaySeg + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + delaySeg + duracionSeg);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + delaySeg);
        osc.stop(ctx.currentTime + delaySeg + duracionSeg + 0.02);
    } catch {}
}

function reproducirPitidoAlarma() {
    reproducirTono(880, 0.22, 0);
    reproducirTono(660, 0.22, 0.26);
    reproducirTono(880, 0.30, 0.52);
    if ('vibrate' in navigator) {
        try { navigator.vibrate([280, 120, 280]); } catch {}
    }
}

function iniciarSonidoAlarma() {
    if (intervaloSonidoAlarma) return;
    reproducirPitidoAlarma();
    intervaloSonidoAlarma = setInterval(reproducirPitidoAlarma, 4000);
}

function detenerSonidoAlarma() {
    if (intervaloSonidoAlarma) {
        clearInterval(intervaloSonidoAlarma);
        intervaloSonidoAlarma = null;
    }
}

function activarYProbarAlertas() {
    asegurarAudioContext();
    reproducirTono(660, 0.14, 0, 0.18);
    reproducirTono(990, 0.20, 0.16, 0.2);

    if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
    }

    const btn = document.getElementById('btn-alerta-header');
    if (btn) {
        btn.classList.add('activo');
        btn.title = 'Alertas sonoras activadas';
    }
}