const CONFIG_DEFAULT = {
    nombreApp: 'Control de Domicilios',
    sedes: ['Minorista', 'Santa Gema', 'Caldas', 'Envigado', 'Vegas'],
    avisoGlobal: '',
    permitirRetro: 'si',
    minutosAlmuerzo: 60,
    prefijos: [{ codigo: 'FLD-000', etiqueta: 'Envigado' }]
};

const KEY_PREFIJO_ADMIN = 'prefijoAdminSeleccionado';
const TEMAS = ['combinado', 'claro', 'oscuro'];
const ICONOS_TEMA = { combinado: '✨', claro: '☀️', oscuro: '🌙' };
const COLOR_TEMA = { combinado: '#0F172A', claro: '#F1F5F9', oscuro: '#0B0F19' };

let configGlobal = clonarConfig(CONFIG_DEFAULT);
let empleadosDB = [];
let domiciliosDB = [];
let esAdminAutenticado = false;
let configCargadaUnaVez = false;
let timerPreviewAdmin = null;

let unsubConfig = null;
let unsubEmpleados = null;
let unsubDomicilios = null;

let audioCtx = null;
let intervaloRelojAlmuerzo = null;
let intervaloSonidoAlarma = null;
let alarmasSilenciadas = new Set();
let notificacionesEnviadas = new Set();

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

function programarPreviewAdmin() {
    if (timerPreviewAdmin) clearTimeout(timerPreviewAdmin);
    timerPreviewAdmin = setTimeout(actualizarPreviewYDuplicado, 180);
}

function domiciliosActivos() {
    return domiciliosDB.filter(d => !d.anulado);
}

// --- ARRANQUE Y SESIÓN ---
document.addEventListener('DOMContentLoaded', () => {
    const temaGuardado = localStorage.getItem('temaVisual') || 'combinado';
    aplicarTemaVisual(TEMAS.includes(temaGuardado) ? temaGuardado : 'combinado');

    const hoy = obtenerFechaLocal();
    ['filtro-admin-inicio', 'filtro-admin-fin', 'admin-reg-fecha'].forEach(id => {
        const input = document.getElementById(id);
        if (input) input.value = hoy;
    });

    if (!auth) {
        const errorEl = document.getElementById('admin-error');
        if (errorEl) {
            errorEl.textContent = 'Autenticación no disponible en este entorno.';
            errorEl.classList.remove('oculto');
        }
        return;
    }

    auth.onAuthStateChanged((user) => {
        const pantallaLogin = document.getElementById('pantalla-login-admin');
        const appAdmin = document.getElementById('app-admin');

        if (user) {
            esAdminAutenticado = true;
            document.getElementById('admin-correo-activo').textContent = user.email || 'Admin';
            pantallaLogin.classList.add('oculto');
            appAdmin.classList.remove('oculto');
            iniciarSuscripcionesFirestore();
            if (!intervaloRelojAlmuerzo) {
                intervaloRelojAlmuerzo = setInterval(evaluarAlmuerzosEnVivo, 1000);
            }
        } else {
            esAdminAutenticado = false;
            detenerSuscripcionesFirestore();
            detenerSonidoAlarma();
            if (intervaloRelojAlmuerzo) {
                clearInterval(intervaloRelojAlmuerzo);
                intervaloRelojAlmuerzo = null;
            }
            document.getElementById('banner-alarma-global').classList.add('oculto');
            appAdmin.classList.add('oculto');
            pantallaLogin.classList.remove('oculto');
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && esAdminAutenticado) evaluarAlmuerzosEnVivo();
    });
});

function iniciarSuscripcionesFirestore() {
    detenerSuscripcionesFirestore();

    unsubConfig = db.collection('configuracion').doc('general').onSnapshot((doc) => {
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
        if (!configCargadaUnaVez || !formularioConfigEnFoco()) {
            cargarFormularioConfiguracion();
        }
        configCargadaUnaVez = true;
        actualizarPreviewYDuplicado();
        evaluarAlmuerzosEnVivo();
    }, (err) => console.error('Error leyendo configuración:', err));

    unsubEmpleados = db.collection('empleados').onSnapshot((snapshot) => {
        empleadosDB = [];
        snapshot.forEach((doc) => {
            empleadosDB.push({ ...doc.data(), cedula: String(doc.data().cedula || doc.id) });
        });
        empleadosDB.sort((a, b) => `${a.nombres} ${a.apellidos}`.localeCompare(`${b.nombres} ${b.apellidos}`));

        actualizarListaEmpleados();
        actualizarSelectEmpleadosAdmin();
        actualizarVistaAdminRegistro();
        actualizarKPIsEnVivo();
        evaluarAlmuerzosEnVivo();
    }, (err) => console.error('Error leyendo empleados:', err));

    unsubDomicilios = db.collection('domicilios').onSnapshot({ includeMetadataChanges: true }, (snapshot) => {
        domiciliosDB = [];
        snapshot.forEach((doc) => {
            const data = doc.data({ serverTimestamps: 'estimate' }) || {};
            domiciliosDB.push({ id: doc.id, ...data, _pendiente: Boolean(doc.metadata.hasPendingWrites) });
        });
        domiciliosDB.sort((a, b) => obtenerOrdenMs(b) - obtenerOrdenMs(a));

        actualizarKPIsEnVivo();
        calcularResumenDiarioEmpleados();
        actualizarVistaAdminRegistro();
        actualizarPreviewYDuplicado();

        const vistaReportes = document.getElementById('vista-reportes');
        if (vistaReportes && !vistaReportes.classList.contains('oculto')) {
            generarReporteAdmin();
        }
    }, (err) => console.error('Error leyendo domicilios:', err));
}

function detenerSuscripcionesFirestore() {
    if (unsubConfig) { unsubConfig(); unsubConfig = null; }
    if (unsubEmpleados) { unsubEmpleados(); unsubEmpleados = null; }
    if (unsubDomicilios) { unsubDomicilios(); unsubDomicilios = null; }
}

function iniciarSesionAdmin() {
    if (!auth) return alert('Autenticación no disponible.');
    const email = document.getElementById('admin-email').value.trim();
    const pass = document.getElementById('admin-pass').value.trim();
    const errorEl = document.getElementById('admin-error');
    errorEl.classList.add('oculto');
    if (!email || !pass) {
        errorEl.textContent = 'Escribe tu correo y contraseña.';
        errorEl.classList.remove('oculto');
        return;
    }
    auth.signInWithEmailAndPassword(email, pass).catch(() => {
        errorEl.textContent = 'Correo o contraseña incorrectos.';
        errorEl.classList.remove('oculto');
    });
}

function cerrarSesionAdmin() {
    if (!auth) return;
    auth.signOut();
}

function recuperarContrasenaAdmin(event) {
    event.preventDefault();
    if (!auth) return alert('Autenticación no disponible.');
    const email = document.getElementById('admin-email').value.trim();
    if (!email) {
        return alert('Escribe primero tu correo en el campo de arriba para enviarte el enlace.');
    }
    if (confirm(`¿Enviar correo de restablecimiento de contraseña a ${email}?`)) {
        auth.sendPasswordResetEmail(email)
            .then(() => alert('Enlace enviado. Revisa tu correo (también SPAM).'))
            .catch(() => alert('No se pudo enviar el correo. Verifica que esté bien escrito.'));
    }
}

// --- TEMA Y VISTAS ---
function aplicarTemaVisual(tema) {
    document.documentElement.setAttribute('data-tema', tema);
    localStorage.setItem('temaVisual', tema);
    const btn = document.getElementById('btn-tema-sidebar');
    if (btn) {
        btn.textContent = ICONOS_TEMA[tema] || '✨';
        btn.title = `Tema: ${tema} (clic para cambiar)`;
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', COLOR_TEMA[tema] || '#0F172A');
}

function ciclarTemaVisual() {
    const actual = document.documentElement.getAttribute('data-tema') || 'combinado';
    const siguiente = TEMAS[(TEMAS.indexOf(actual) + 1) % TEMAS.length];
    aplicarTemaVisual(siguiente);
}

function cambiarVista(vistaActiva) {
    const vistas = ['admin-registro', 'empleado', 'reportes', 'config'];
    vistas.forEach(vista => {
        document.getElementById(`vista-${vista}`)?.classList.add('oculto');
        document.getElementById(`btn-tab-${vista}`)?.classList.remove('activo');
    });
    document.getElementById(`vista-${vistaActiva}`)?.classList.remove('oculto');
    document.getElementById(`btn-tab-${vistaActiva}`)?.classList.add('activo');

    if (vistaActiva === 'reportes') generarReporteAdmin();
    if (vistaActiva === 'admin-registro') {
        actualizarSelectEmpleadosAdmin();
        actualizarVistaAdminRegistro();
    }
    if (vistaActiva === 'config') {
        cargarFormularioConfiguracion();
        renderizarPrefijosConfig();
    }
}

// --- RESUMEN EN VIVO DE HOY (TARJETAS DE ARRANQUE) ---
function actualizarKPIsEnVivo() {
    const hoy = obtenerFechaLocal();
    const deHoy = domiciliosActivos().filter(d => d.fecha === hoy);
    const enRuta = deHoy.filter(d => d.estado === 'En ruta').length;
    const novedades = deHoy.filter(d => d.estado === 'Novedad').length;
    const enAlmuerzo = empleadosDB.filter(e => e.enAlmuerzo && e.almuerzoInicioMs).length;

    document.getElementById('kpi-hoy-total').textContent = String(deHoy.length);
    document.getElementById('kpi-hoy-ruta').textContent = String(enRuta);
    document.getElementById('kpi-hoy-novedad').textContent = String(novedades);
    document.getElementById('kpi-hoy-almuerzo').textContent = String(enAlmuerzo);
}

// --- CONFIGURACIÓN Y PREFIJOS ---
function formularioConfigEnFoco() {
    const form = document.getElementById('form-config-global');
    return form ? form.contains(document.activeElement) : false;
}

function aplicarConfiguracionUI() {
    const nombre = configGlobal.nombreApp || CONFIG_DEFAULT.nombreApp;
    document.title = `Admin — ${nombre}`;
    const tituloSidebar = document.getElementById('titulo-app-sidebar');
    if (tituloSidebar) tituloSidebar.textContent = nombre;
    const tituloLogin = document.getElementById('titulo-login-admin');
    if (tituloLogin) tituloLogin.textContent = nombre;

    poblarSelectSedes();
    poblarSelectPrefijosAdmin();
    renderizarPrefijosConfig();
}

function poblarSelectSedes() {
    const select = document.getElementById('punto-venta-base');
    if (select) {
        const valorActual = select.value;
        select.innerHTML = '<option value="">Seleccione PDV...</option>' +
            configGlobal.sedes.map(sede => `<option value="${escaparHTML(sede)}">${escaparHTML(sede)}</option>`).join('');
        if (configGlobal.sedes.includes(valorActual)) select.value = valorActual;
    }

    const filtroSede = document.getElementById('filtro-admin-sede');
    if (filtroSede) {
        const actual = filtroSede.value;
        filtroSede.innerHTML = '<option value="">Todas</option>' +
            configGlobal.sedes.map(sede => `<option value="${escaparHTML(sede)}">${escaparHTML(sede)}</option>`).join('');
        if (configGlobal.sedes.includes(actual)) filtroSede.value = actual;
    }
}

function poblarSelectPrefijosAdmin() {
    const select = document.getElementById('admin-reg-prefijo');
    if (!select) return;

    const guardado = localStorage.getItem(KEY_PREFIJO_ADMIN);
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
        localStorage.setItem(KEY_PREFIJO_ADMIN, codigos[0]);
    } else {
        select.value = '';
    }
}

function alCambiarPrefijoAdmin() {
    const select = document.getElementById('admin-reg-prefijo');
    if (!select) return;
    localStorage.setItem(KEY_PREFIJO_ADMIN, select.value);
    actualizarPreviewYDuplicado();
}

function cargarFormularioConfiguracion() {
    const elNombre = document.getElementById('cfg-nombre-app');
    if (!elNombre) return;
    elNombre.value = configGlobal.nombreApp;
    document.getElementById('cfg-minutos-almuerzo').value = configGlobal.minutosAlmuerzo;
    document.getElementById('cfg-sedes').value = configGlobal.sedes.join(', ');
    document.getElementById('cfg-aviso').value = configGlobal.avisoGlobal;
    document.getElementById('cfg-permitir-retro').value = configGlobal.permitirRetro;
}

function guardarConfiguracionGlobal(event) {
    event.preventDefault();
    const nombreApp = document.getElementById('cfg-nombre-app').value.trim() || CONFIG_DEFAULT.nombreApp;
    const minutosAlmuerzo = Math.min(180, Math.max(5, Number(document.getElementById('cfg-minutos-almuerzo').value) || 60));
    const sedes = [...new Set(
        document.getElementById('cfg-sedes').value.split(',').map(s => s.trim()).filter(Boolean)
    )];
    const avisoGlobal = document.getElementById('cfg-aviso').value.trim();
    const permitirRetro = document.getElementById('cfg-permitir-retro').value === 'no' ? 'no' : 'si';

    if (sedes.length === 0) return alert('Debes dejar al menos una sede o punto de venta.');

    db.collection('configuracion').doc('general').set({
        nombreApp, minutosAlmuerzo, sedes, avisoGlobal, permitirRetro
    }, { merge: true }).then(() => {
        mostrarMensaje('mensaje-exito-config', '¡Configuración actualizada en todos los dispositivos!');
    }).catch(err => alert('Error guardando configuración: ' + err.message));
}

function renderizarPrefijosConfig() {
    const contenedor = document.getElementById('lista-prefijos-config');
    if (!contenedor) return;

    if (configGlobal.prefijos.length === 0) {
        contenedor.innerHTML = '<p class="text-small" style="text-align:center;">No hay prefijos aún. Agrega el primero abajo.</p>';
        return;
    }

    contenedor.innerHTML = configGlobal.prefijos.map((p, idx) => `
        <div class="prefijo-row">
            <input type="text" id="pref-cod-${idx}" class="pref-codigo" value="${escaparHTML(p.codigo)}" placeholder="Ej. FLD-000">
            <input type="text" id="pref-eti-${idx}" class="pref-etiqueta" value="${escaparHTML(p.etiqueta)}" placeholder="Punto de venta / etiqueta">
            <button type="button" class="btn-pref-save" onclick="guardarEdicionPrefijo(${idx})" title="Guardar cambios">💾</button>
            <button type="button" class="btn-pref-del" onclick="eliminarPrefijoConfig(${idx})" title="Eliminar">🗑️</button>
        </div>
    `).join('');
}

function agregarPrefijoConfig() {
    const inputCod = document.getElementById('nuevo-prefijo-codigo');
    const inputEti = document.getElementById('nuevo-prefijo-etiqueta');
    const codigo = normalizarPrefijoCodigo(inputCod.value);
    const etiqueta = inputEti.value.trim();

    if (!codigo) return alert('Escribe un código válido sin espacios.');
    if (configGlobal.prefijos.some(p => normalizarPrefijoCodigo(p.codigo) === codigo)) {
        return alert(`El prefijo ${codigo} ya existe.`);
    }

    const nuevaLista = [...configGlobal.prefijos, { codigo, etiqueta }];
    db.collection('configuracion').doc('general').set({ prefijos: nuevaLista }, { merge: true })
        .then(() => {
            inputCod.value = '';
            inputEti.value = '';
            mostrarMensaje('mensaje-exito-prefijos', `Prefijo ${codigo} agregado.`);
        })
        .catch(err => alert('Error agregando prefijo: ' + err.message));
}

function guardarEdicionPrefijo(index) {
    const inputCod = document.getElementById(`pref-cod-${index}`);
    const inputEti = document.getElementById(`pref-eti-${index}`);
    if (!inputCod || !inputEti) return;

    const codigo = normalizarPrefijoCodigo(inputCod.value);
    const etiqueta = inputEti.value.trim();
    if (!codigo) return alert('El código no puede quedar vacío.');

    const duplicado = configGlobal.prefijos.some((p, i) => i !== index && normalizarPrefijoCodigo(p.codigo) === codigo);
    if (duplicado) return alert(`Ya existe otro prefijo llamado ${codigo}.`);

    const nuevaLista = configGlobal.prefijos.map((p, i) => (i === index ? { codigo, etiqueta } : p));
    db.collection('configuracion').doc('general').set({ prefijos: nuevaLista }, { merge: true })
        .then(() => mostrarMensaje('mensaje-exito-prefijos', `Prefijo ${codigo} actualizado.`))
        .catch(err => alert('Error actualizando prefijo: ' + err.message));
}

function eliminarPrefijoConfig(index) {
    const objetivo = configGlobal.prefijos[index];
    if (!objetivo) return;
    if (!confirm(`¿Eliminar el prefijo "${objetivo.codigo}"?`)) return;

    const nuevaLista = configGlobal.prefijos.filter((_, i) => i !== index);
    db.collection('configuracion').doc('general').set({ prefijos: nuevaLista }, { merge: true })
        .then(() => mostrarMensaje('mensaje-exito-prefijos', `Prefijo ${objetivo.codigo} eliminado.`, true))
        .catch(err => alert('Error eliminando prefijo: ' + err.message));
}

// --- REGISTRO ADMIN ---
function actualizarSelectEmpleadosAdmin() {
    const select = document.getElementById('admin-reg-empleado');
    if (!select) return;
    const valorActual = select.value;

    let html = '<option value="">Selecciona un empleado...</option>';
    html += empleadosDB.map(emp => {
        const label = `${emp.avatar || '👤'} ${emp.nombres} ${emp.apellidos} (${emp.sede} · CC ${emp.cedula})`;
        return `<option value="${escaparHTML(emp.cedula)}">${escaparHTML(label)}</option>`;
    }).join('');
    select.innerHTML = html;

    if (empleadosDB.some(e => String(e.cedula) === valorActual)) {
        select.value = valorActual;
    }
}

function alCambiarEmpleadoAdmin() {
    actualizarVistaAdminRegistro();
    actualizarPreviewYDuplicado();
}

function alCambiarFechaAdminReg() {
    actualizarVistaAdminRegistro();
    actualizarPreviewYDuplicado();
}

function buscarCoincidenciasDia(factura, fecha) {
    const key = factura.toLowerCase();
    return domiciliosActivos().filter(d => String(d.factura || '').toLowerCase() === key && d.fecha === fecha);
}

function describirCoincidencias(coincidencias, cedulaObjetivo) {
    const cedulasPrevias = [...new Set(coincidencias.map(d => String(d.cedula)))];
    const mismo = cedulaObjetivo && cedulasPrevias.includes(String(cedulaObjetivo));
    const otros = cedulasPrevias
        .filter(c => c !== String(cedulaObjetivo))
        .map(c => {
            const emp = empleadosDB.find(e => String(e.cedula) === c);
            return emp ? `${emp.nombres} ${emp.apellidos}` : `CC ${c}`;
        });

    if (mismo && otros.length > 0) {
        return `Ya la tiene este empleado y ${otros.join(', ')} (${coincidencias.length}x). Se guardará igual.`;
    }
    if (mismo) {
        return `Ya fue registrada ese día por este mismo empleado (${coincidencias.length}x).`;
    }
    return `Ya la registró ${otros.join(', ') || 'otro compañero'}. Se guardará igual (posible apoyo).`;
}

function actualizarPreviewYDuplicado() {
    const previewEl = document.getElementById('preview-factura-admin');
    const alertaEl = document.getElementById('alerta-duplicado-admin');
    if (!previewEl || !alertaEl) return;

    const raw = document.getElementById('admin-reg-factura')?.value || '';
    const prefijo = document.getElementById('admin-reg-prefijo')?.value || '';
    const fecha = document.getElementById('admin-reg-fecha')?.value || obtenerFechaLocal();
    const cedulaObj = document.getElementById('admin-reg-empleado')?.value || '';

    const factura = construirFacturaCompleta(raw, prefijo);
    if (!factura) {
        previewEl.classList.add('oculto');
        alertaEl.classList.add('oculto');
        return;
    }

    previewEl.innerHTML = `Se guardará como: <strong>${escaparHTML(factura)}</strong> (${escaparHTML(fecha)})`;
    previewEl.classList.remove('oculto');

    const coincidencias = buscarCoincidenciasDia(factura, fecha);
    if (coincidencias.length > 0) {
        alertaEl.textContent = `⚠️ ${describirCoincidencias(coincidencias, cedulaObj)}`;
        alertaEl.classList.remove('oculto');
    } else {
        alertaEl.classList.add('oculto');
    }
}

function actualizarVistaAdminRegistro() {
    const selectEmp = document.getElementById('admin-reg-empleado');
    const statsDiv = document.getElementById('admin-reg-stats');
    const tbody = document.getElementById('admin-reg-lista-dia');
    const contador = document.getElementById('admin-reg-contador-tabla');
    if (!selectEmp || !tbody) return;

    const cedula = selectEmp.value;
    const fechaSel = document.getElementById('admin-reg-fecha').value || obtenerFechaLocal();
    const empleado = empleadosDB.find(e => String(e.cedula) === cedula);

    if (!empleado) {
        statsDiv.classList.add('oculto');
        contador.textContent = '0';
        tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--text-muted); padding:15px;">Selecciona un empleado para ver sus pedidos.</td></tr>';
        return;
    }

    statsDiv.classList.remove('oculto');
    const hoy = obtenerFechaLocal();
    const mesActual = hoy.substring(0, 7);
    const activos = domiciliosActivos();
    document.getElementById('admin-reg-hoy').textContent = String(activos.filter(d => String(d.cedula) === cedula && d.fecha === hoy).length);
    document.getElementById('admin-reg-mes').textContent = String(activos.filter(d => String(d.cedula) === cedula && d.mes === mesActual).length);
    actualizarChipAlmuerzoAdminReg(empleado);

    const pedidos = activos.filter(d => String(d.cedula) === cedula && d.fecha === fechaSel);
    contador.textContent = String(pedidos.length);

    if (pedidos.length === 0) {
        tbody.innerHTML = '<tr><td colspan="3" style="text-align:center; color:var(--text-muted); padding:15px;">No hay pedidos en esta fecha.</td></tr>';
        return;
    }

    tbody.innerHTML = pedidos.map(p => {
        const coincidencias = buscarCoincidenciasDia(String(p.factura || ''), p.fecha);
        const badgeDup = coincidencias.length > 1 ? `<span class="badge-mini badge-dup">⚠️ ${coincidencias.length}x</span>` : '';
        const badgeMotivo = p.motivo ? `<span class="badge-mini badge-motivo">${escaparHTML(p.motivo)}</span>` : '';
        const badgeOrigen = p.origen === 'Admin' ? '<span class="badge-mini badge-origen">Admin</span>' : '';
        const txtObs = p.observacion ? `<br><small style="color:#B45309;">📝 ${escaparHTML(p.observacion)}</small>` : '';
        const txtCobro = (p.valorCobro !== null && p.valorCobro !== undefined && p.valorCobro !== '')
            ? `<br><small style="color:#059669; font-weight:600;">$${Number(p.valorCobro).toLocaleString('es-CO')} ${p.metodoPago ? '· ' + escaparHTML(p.metodoPago) : ''}</small>`
            : '';
        const estiloFila = coincidencias.length > 1 ? 'background-color: rgba(239, 68, 68, 0.08);' : '';
        const idEsc = escaparJS(p.id);

        return `<tr style="${estiloFila}">
            <td>
                <strong>${escaparHTML(p.factura)}</strong>${badgeDup}${badgeOrigen}${badgeMotivo}
                <br><small style="color:var(--text-muted);">${escaparHTML(formatearHoraPedido(p))}</small>${txtObs}${txtCobro}
            </td>
            <td>
                <select onchange="actualizarEstado('${idEsc}', this.value)" style="padding:5px; border-radius:6px; border:1px solid var(--borde);">
                    <option value="Entregado" ${p.estado === 'Entregado' ? 'selected' : ''}>✅ Entregado</option>
                    <option value="En ruta" ${p.estado === 'En ruta' ? 'selected' : ''}>🛵 En ruta</option>
                    <option value="Novedad" ${p.estado === 'Novedad' ? 'selected' : ''}>⚠️ Novedad</option>
                </select>
            </td>
            <td style="white-space:nowrap;">
                <button type="button" class="btn-accion-sm" style="background:rgba(37,99,235,0.12); color:var(--primario);" onclick="editarFacturaAdmin('${idEsc}')" title="Editar factura">✏️</button>
                <button type="button" class="btn-accion-sm" onclick="anularPedido('${idEsc}')" title="Enviar a papelera">🗑️</button>
            </td>
        </tr>`;
    }).join('');
}

function guardarDomicilioAdmin(event) {
    event.preventDefault();
    const cedula = document.getElementById('admin-reg-empleado')?.value || '';
    const empleado = empleadosDB.find(e => String(e.cedula) === cedula);
    if (!empleado) return alert('Primero selecciona un domiciliario.');

    const facturaInput = document.getElementById('admin-reg-factura');
    if (!facturaInput) return;
    const prefijo = document.getElementById('admin-reg-prefijo')?.value || '';
    const factura = construirFacturaCompleta(facturaInput.value, prefijo);
    if (!factura) return;

    const estadoPedido = document.getElementById('admin-reg-estado')?.value || 'Entregado';
    const motivo = document.getElementById('admin-reg-motivo')?.value || '';
    const observacion = estadoPedido === 'Novedad' ? (document.getElementById('admin-reg-observacion')?.value.trim() || '') : '';
    const valorRaw = document.getElementById('admin-reg-valor')?.value;
    const valorNum = valorRaw === '' || valorRaw == null ? null : Number(valorRaw);
    if (valorNum !== null && (!Number.isFinite(valorNum) || valorNum < 0)) {
        return alert('Ingresa un valor de cobro válido.');
    }
    const valorCobro = valorNum;
    const metodoPago = document.getElementById('admin-reg-metodo')?.value || '';
    if (valorCobro !== null && valorCobro > 0 && !metodoPago) {
        return alert('Selecciona el método de pago para el valor cobrado.');
    }

    const fechaFinalStr = document.getElementById('admin-reg-fecha')?.value || obtenerFechaLocal();
    const horaFinalStr = document.getElementById('admin-reg-hora')?.value || obtenerHoraLocal();
    const coincidencias = buscarCoincidenciasDia(factura, fechaFinalStr);
    const correoAdmin = auth && auth.currentUser ? auth.currentUser.email : 'Admin';
    const docId = db.collection('domicilios').doc().id;

    db.collection('domicilios').doc(docId).set({
        cedula: String(empleado.cedula),
        factura,
        prefijo: normalizarPrefijoCodigo(prefijo),
        estado: estadoPedido,
        motivo,
        observacion,
        valorCobro,
        metodoPago,
        anulado: false,
        origen: 'Admin',
        registradoPor: correoAdmin,
        sede: empleado.sede,
        fechaExacta: `${fechaFinalStr} ${horaFinalStr}`,
        fecha: fechaFinalStr,
        hora: horaFinalStr,
        mes: fechaFinalStr.substring(0, 7),
        creadoMs: Date.now(),
        timestamp: firebase.firestore.FieldValue.serverTimestamp()
    }).then(() => {
        const setVal = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.value = val;
        };

        facturaInput.value = '';
        setVal('admin-reg-estado', 'Entregado');
        setVal('admin-reg-motivo', '');
        setVal('admin-reg-observacion', '');
        document.getElementById('admin-bloque-obs-novedad')?.classList.add('oculto');
        setVal('admin-reg-valor', '');
        setVal('admin-reg-metodo', '');
        actualizarPreviewYDuplicado();
        facturaInput.focus();

        if (coincidencias.length > 0) {
            mostrarMensaje('mensaje-exito-admin-domicilio', `⚠️ Cargada ${factura} a ${empleado.nombres} (repetida).`, true, 3200);
        } else {
            mostrarMensaje('mensaje-exito-admin-domicilio', `✅ Cargada ${factura} a ${empleado.nombres} ${empleado.apellidos}.`, false, 2200);
        }
    }).catch(err => alert('Error cargando pedido: ' + err.message));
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
        .catch(err => alert('Error actualizando estado: ' + err.message));
}

function editarFacturaAdmin(idPedido) {
    const pedido = domiciliosDB.find(p => p.id === idPedido);
    if (!pedido) return;
    const nueva = prompt('Corregir número de factura:', pedido.factura || '');
    if (nueva === null) return;
    const limpio = nueva.trim().replace(/\s+/g, '').toUpperCase();
    if (!limpio) return alert('El número de factura no puede quedar vacío.');

    db.collection('domicilios').doc(idPedido).update({ factura: limpio })
        .catch(err => alert('No se pudo editar la factura: ' + err.message));
}

function anularPedido(id) {
    if (confirm('¿Enviar este pedido a la papelera? (Podrás restaurarlo desde Reportes > Papelera)')) {
        db.collection('domicilios').doc(id).update({
            anulado: true,
            anuladoEn: obtenerFechaLocal() + ' ' + obtenerHoraLocal()
        }).catch(err => alert('No se pudo anular: ' + err.message));
    }
}

function restaurarPedido(id) {
    db.collection('domicilios').doc(id).update({
        anulado: false,
        anuladoEn: null
    }).catch(err => alert('No se pudo restaurar: ' + err.message));
}

function eliminarPedidoDefinitivo(id) {
    if (confirm('⚠️ Esto eliminará el pedido PERMANENTEMENTE de la nube. ¿Continuar?')) {
        db.collection('domicilios').doc(id).delete()
            .catch(err => alert('No se pudo eliminar: ' + err.message));
    }
}

// --- PERSONAL Y CONTROL DE ALMUERZOS ---
function guardarEmpleado(event) {
    event.preventDefault();
    const cedula = document.getElementById('cedula-registro').value.trim();
    const nombres = document.getElementById('nombres').value.trim();
    const apellidos = document.getElementById('apellidos').value.trim();
    const sede = document.getElementById('punto-venta-base').value;
    const avatar = document.getElementById('avatar-registro').value;

    if (empleadosDB.some(emp => String(emp.cedula) === cedula)) {
        return alert('Ya existe un empleado registrado con esta cédula.');
    }

    if (cedula && nombres && apellidos && sede) {
        db.collection('empleados').doc(cedula).set({
            cedula,
            nombres,
            apellidos,
            sede,
            avatar,
            enAlmuerzo: false,
            almuerzoInicioMs: null,
            almuerzoInicioHora: null,
            almuerzoDuracionMin: null
        }).then(() => {
            document.getElementById('form-empleado').reset();
            mostrarMensaje('mensaje-exito-empleado', '¡Empleado añadido correctamente!');
        }).catch(err => alert('Error guardando empleado: ' + err.message));
    }
}

function eliminarEmpleado(cedula) {
    if (confirm('¿Eliminar este empleado de la nube?')) {
        db.collection('empleados').doc(String(cedula)).delete()
            .catch(err => alert('Error eliminando empleado: ' + err.message));
    }
}

function actualizarListaEmpleados() {
    const contenedor = document.getElementById('lista-empleados-contenedor');
    if (!contenedor) return;

    if (empleadosDB.length === 0) {
        contenedor.innerHTML = '<p class="text-small">No hay empleados registrados.</p>';
        return;
    }

    contenedor.innerHTML = empleadosDB.map(emp => {
        const cedulaStr = String(emp.cedula);
        const cedulaJS = escaparJS(cedulaStr);
        const enAlmuerzo = Boolean(emp.enAlmuerzo && emp.almuerzoInicioMs);

        return `
        <div class="empleado-admin-item">
            <div style="display:flex; align-items:center; gap:12px;">
                <span style="font-size:28px;">${escaparHTML(emp.avatar || '👤')}</span>
                <div>
                    <strong>${escaparHTML(emp.nombres)} ${escaparHTML(emp.apellidos)}</strong>
                    <br><small style="color:var(--text-muted);">CC: ${escaparHTML(cedulaStr)} · ${escaparHTML(emp.sede)}</small>
                </div>
            </div>
            <div class="empleado-admin-acciones">
                <div class="almuerzo-control" title="Activa cuando salga a almorzar">
                    <span style="font-size:13px;">🍽️</span>
                    <label class="switch-almuerzo">
                        <input type="checkbox" ${enAlmuerzo ? 'checked' : ''} onchange="toggleAlmuerzoEmpleado('${cedulaJS}', this.checked)">
                        <span class="switch-slider"></span>
                    </label>
                    <span id="timer-admin-${escaparHTML(cedulaStr)}" class="timer-admin-badge">${enAlmuerzo ? '...' : 'Disponible'}</span>
                </div>
                <button type="button" class="btn-accion-sm" onclick="eliminarEmpleado('${cedulaJS}')">Eliminar</button>
            </div>
        </div>`;
    }).join('');

    evaluarAlmuerzosEnVivo();
}

function toggleAlmuerzoEmpleado(cedula, activar) {
    const ref = db.collection('empleados').doc(String(cedula));
    if (activar) {
        const duracionMin = Math.min(180, Math.max(5, Number(configGlobal.minutosAlmuerzo) || 60));
        ref.update({
            enAlmuerzo: true,
            almuerzoInicioMs: Date.now(),
            almuerzoInicioHora: obtenerHoraLocal(),
            almuerzoDuracionMin: duracionMin
        }).catch(err => alert('Error iniciando almuerzo: ' + err.message));
    } else {
        ref.update({
            enAlmuerzo: false,
            almuerzoInicioMs: null,
            almuerzoInicioHora: null,
            almuerzoDuracionMin: null
        }).catch(err => alert('Error finalizando almuerzo: ' + err.message));
    }
}

function finalizarAlmuerzosVencidos() {
    const ahora = Date.now();
    empleadosDB.forEach(emp => {
        if (!emp.enAlmuerzo || !emp.almuerzoInicioMs) return;
        if (calcularEstadoAlmuerzo(emp, ahora).estado === 'vencido') {
            toggleAlmuerzoEmpleado(emp.cedula, false);
        }
    });
}

function calcularEstadoAlmuerzo(emp, ahoraMs) {
    const duracionMin = Number(emp.almuerzoDuracionMin || configGlobal.minutosAlmuerzo) || 60;
    const totalMs = duracionMin * 60 * 1000;
    const transcurridoMs = Math.max(0, ahoraMs - Number(emp.almuerzoInicioMs));
    const restanteMs = totalMs - transcurridoMs;

    let estado = 'activo';
    if (restanteMs <= 0) estado = 'vencido';
    else if (restanteMs <= 5 * 60 * 1000) estado = 'por-vencer';

    return { duracionMin, restanteMs, estado, clave: `${emp.cedula}_${emp.almuerzoInicioMs}` };
}

function actualizarChipAlmuerzoAdminReg(empleado) {
    const chip = document.getElementById('admin-reg-almuerzo-chip');
    if (!chip || !empleado) return;
    if (empleado.enAlmuerzo && empleado.almuerzoInicioMs) {
        const info = calcularEstadoAlmuerzo(empleado, Date.now());
        chip.textContent = info.estado === 'vencido'
            ? `⏰ ${formatearDuracion(info.restanteMs)}`
            : `🍽️ ${formatearDuracion(info.restanteMs)}`;
        chip.style.color = info.estado === 'vencido' ? '#DC2626' : (info.estado === 'por-vencer' ? '#D97706' : '#2563EB');
    } else {
        chip.textContent = 'Disponible';
        chip.style.color = 'var(--secundario)';
    }
}

function evaluarAlmuerzosEnVivo() {
    if (!esAdminAutenticado) return;
    const ahora = Date.now();
    const enAlmuerzo = empleadosDB.filter(e => e.enAlmuerzo && e.almuerzoInicioMs);

    empleadosDB.forEach(emp => {
        const badge = document.getElementById(`timer-admin-${emp.cedula}`);
        if (!badge) return;
        if (emp.enAlmuerzo && emp.almuerzoInicioMs) {
            const info = calcularEstadoAlmuerzo(emp, ahora);
            badge.className = `timer-admin-badge ${info.estado}`;
            badge.textContent = info.estado === 'vencido' ? `Venc. ${formatearDuracion(info.restanteMs)}` : formatearDuracion(info.restanteMs);
        } else {
            badge.className = 'timer-admin-badge';
            badge.textContent = 'Disponible';
        }
    });

    const resumenTexto = document.getElementById('resumen-almuerzos-texto');
    if (resumenTexto) {
        resumenTexto.textContent = enAlmuerzo.length > 0
            ? `${enAlmuerzo.length} empleado(s) en almuerzo (límite configurado: ${configGlobal.minutosAlmuerzo} min).`
            : 'Activa el interruptor cuando un empleado salga a comer; el reloj corre en vivo en su celular y aquí.';
    }

    const selectAdminEmp = document.getElementById('admin-reg-empleado');
    if (selectAdminEmp && selectAdminEmp.value) {
        const empSel = empleadosDB.find(e => String(e.cedula) === selectAdminEmp.value);
        if (empSel) actualizarChipAlmuerzoAdminReg(empSel);
    }

    const barraAdmin = document.getElementById('barra-almuerzos-admin');
    const listaBarra = document.getElementById('barra-almuerzos-lista');

    if (enAlmuerzo.length > 0) {
        barraAdmin.classList.remove('oculto');
        const firmaActual = enAlmuerzo.map(e => `${e.cedula}_${e.almuerzoInicioMs}`).join('|');

        if (listaBarra.dataset.firma !== firmaActual) {
            listaBarra.dataset.firma = firmaActual;
            listaBarra.innerHTML = enAlmuerzo.map(emp => {
                const info = calcularEstadoAlmuerzo(emp, ahora);
                const clasePill = info.estado === 'activo' ? '' : info.estado;
                const icono = info.estado === 'vencido' ? '⏰' : '🍽️';
                return `<span id="pill-alm-${escaparHTML(emp.cedula)}" class="pill-almuerzo ${clasePill}">
                    <span class="pill-ico">${icono}</span> ${escaparHTML(emp.nombres)} · <span class="pill-tiempo">${formatearDuracion(info.restanteMs)}</span>
                    <button type="button" onclick="toggleAlmuerzoEmpleado('${escaparJS(emp.cedula)}', false)" title="Finalizar almuerzo">✕</button>
                </span>`;
            }).join('');
        } else {
            enAlmuerzo.forEach(emp => {
                const pill = document.getElementById(`pill-alm-${emp.cedula}`);
                if (!pill) return;
                const info = calcularEstadoAlmuerzo(emp, ahora);
                pill.className = `pill-almuerzo ${info.estado === 'activo' ? '' : info.estado}`;
                const icoEl = pill.querySelector('.pill-ico');
                const tEl = pill.querySelector('.pill-tiempo');
                if (icoEl) icoEl.textContent = info.estado === 'vencido' ? '⏰' : '🍽️';
                if (tEl) tEl.textContent = formatearDuracion(info.restanteMs);
            });
        }
    } else {
        listaBarra.dataset.firma = '';
        listaBarra.innerHTML = '';
        barraAdmin.classList.add('oculto');
    }

    const vencidos = enAlmuerzo
        .map(emp => ({ emp, info: calcularEstadoAlmuerzo(emp, ahora) }))
        .filter(item => item.info.estado === 'vencido');
    const noSilenciados = vencidos.filter(item => !alarmasSilenciadas.has(item.info.clave));

    const bannerGlobal = document.getElementById('banner-alarma-global');
    if (noSilenciados.length > 0) {
        const nombres = noSilenciados.map(item => `${item.emp.nombres} ${item.emp.apellidos}`).join(', ');
        document.getElementById('texto-alarma-global').textContent = `⏰ Almuerzo cumplido: ${nombres}`;
        bannerGlobal.classList.remove('oculto');
        iniciarSonidoAlarma();

        if ('Notification' in window && Notification.permission === 'granted') {
            noSilenciados.forEach(({ emp, info }) => {
                if (!notificacionesEnviadas.has(info.clave)) {
                    notificacionesEnviadas.add(info.clave);
                    try {
                        new Notification('⏰ Tiempo de almuerzo cumplido', {
                            body: `${emp.nombres} ${emp.apellidos} ya cumplió su tiempo de alimentación.`
                        });
                    } catch {}
                }
            });
        }
    } else {
        bannerGlobal.classList.add('oculto');
        detenerSonidoAlarma();
    }
}

function silenciarAlarmasActivas() {
    const ahora = Date.now();
    empleadosDB.forEach(emp => {
        if (!emp.enAlmuerzo || !emp.almuerzoInicioMs) return;
        const info = calcularEstadoAlmuerzo(emp, ahora);
        if (info.estado === 'vencido') alarmasSilenciadas.add(info.clave);
    });
    detenerSonidoAlarma();
    evaluarAlmuerzosEnVivo();
}

// --- SONIDO ---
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

    document.querySelectorAll('.btn-sonido-chip').forEach(btn => {
        btn.classList.add('activo');
        btn.textContent = '🔔 Alertas activas';
    });
    const iconBtn = document.getElementById('btn-alerta-sidebar');
    if (iconBtn) iconBtn.classList.add('activo');
}

// --- AUDITORÍA, FILTROS Y REPORTES ---
function analizarAuditoria(domicilios) {
    const grupos = {};
    domicilios.forEach(dom => {
        const clave = `${dom.fecha}_${String(dom.factura || '').toLowerCase()}`;
        if (!grupos[clave]) grupos[clave] = { total: 0, cedulas: new Set() };
        grupos[clave].total += 1;
        grupos[clave].cedulas.add(String(dom.cedula));
    });

    let unicas = 0, duplicadosMismo = 0, compartidasOtro = 0;
    domicilios.forEach(dom => {
        const g = grupos[`${dom.fecha}_${String(dom.factura || '').toLowerCase()}`];
        if (g.total <= 1) unicas++;
        else if (g.cedulas.size > 1) compartidasOtro++;
        else duplicadosMismo++;
    });

    return { grupos, totalPedidos: domicilios.length, unicas, duplicadosMismo, compartidasOtro };
}

function clasificarFilaAuditoria(dom, grupos) {
    const g = grupos[`${dom.fecha}_${String(dom.factura || '').toLowerCase()}`] || { total: 1, cedulas: new Set([String(dom.cedula)]) };
    if (g.total <= 1) return { tipo: 'Única', repeticiones: 1, claseBadge: '' };
    if (g.cedulas.size > 1) return { tipo: 'Compartida / Apoyo', repeticiones: g.total, claseBadge: 'badge-compartida' };
    return { tipo: 'Duplicado mismo empleado', repeticiones: g.total, claseBadge: 'badge-dup' };
}

function obtenerFiltradosReporte() {
    const fechaInicio = document.getElementById('filtro-admin-inicio')?.value;
    const fechaFin = document.getElementById('filtro-admin-fin')?.value;
    const sedeFiltro = document.getElementById('filtro-admin-sede')?.value || '';
    const estadoFiltro = document.getElementById('filtro-admin-estado')?.value || '';
    const soloDup = Boolean(document.getElementById('filtro-solo-duplicados')?.checked);
    const verAnulados = Boolean(document.getElementById('filtro-ver-anulados')?.checked);

    let base = domiciliosDB.filter(dom => {
        if (verAnulados ? !dom.anulado : Boolean(dom.anulado)) return false;
        if (fechaInicio && dom.fecha < fechaInicio) return false;
        if (fechaFin && dom.fecha > fechaFin) return false;
        if (sedeFiltro && dom.sede !== sedeFiltro) return false;
        if (estadoFiltro && dom.estado !== estadoFiltro) return false;
        return true;
    });

    const auditoria = analizarAuditoria(base);
    if (soloDup) {
        base = base.filter(dom => {
            const g = auditoria.grupos[`${dom.fecha}_${String(dom.factura || '').toLowerCase()}`];
            return g && g.total > 1;
        });
    }

    return { filtrados: base, auditoria, verAnulados };
}

function generarReporteAdmin() {
    const contenedor = document.getElementById('contenedor-reporte-admin');
    const kpiCont = document.getElementById('resumen-auditoria-reportes');
    const cajaCont = document.getElementById('resumen-caja-reportes');
    if (!contenedor) return;

    const { filtrados, auditoria, verAnulados } = obtenerFiltradosReporte();

    kpiCont.innerHTML = `
        <div class="kpi-mini"><strong>${auditoria.totalPedidos}</strong><span>${verAnulados ? 'Anulados' : 'Total'}</span></div>
        <div class="kpi-mini ok"><strong>${auditoria.unicas}</strong><span>Únicas</span></div>
        <div class="kpi-mini danger"><strong>${auditoria.duplicadosMismo}</strong><span>Duplicadas</span></div>
        <div class="kpi-mini warn"><strong>${auditoria.compartidasOtro}</strong><span>Compartidas</span></div>
    `;

    let totalEfectivo = 0, totalTransf = 0, totalDatafono = 0;
    filtrados.forEach(p => {
        const val = Number(p.valorCobro) || 0;
        if (val > 0) {
            if (p.metodoPago === 'Efectivo') totalEfectivo += val;
            else if (p.metodoPago === 'Transferencia') totalTransf += val;
            else if (p.metodoPago === 'Datáfono / Plataforma') totalDatafono += val;
        }
    });
    const totalCaja = totalEfectivo + totalTransf + totalDatafono;
    if (totalCaja > 0 && !verAnulados) {
        cajaCont.innerHTML = `
            <span>💰 <strong>Cuadre del filtro:</strong></span>
            <span>💵 Efectivo: <strong>$${totalEfectivo.toLocaleString('es-CO')}</strong></span>
            <span>📲 Transf.: <strong>$${totalTransf.toLocaleString('es-CO')}</strong></span>
            <span>💳 Datáfono: <strong>$${totalDatafono.toLocaleString('es-CO')}</strong></span>
            <span>Total: <strong>$${totalCaja.toLocaleString('es-CO')}</strong></span>
        `;
        cajaCont.classList.remove('oculto');
    } else {
        cajaCont.classList.add('oculto');
    }

    contenedor.innerHTML = '';
    let hayRegistros = false;

    empleadosDB.forEach(emp => {
        const pedidos = filtrados.filter(dom => String(dom.cedula) === String(emp.cedula));
        if (pedidos.length === 0) return;
        hayRegistros = true;

        const efectivoEmp = pedidos
            .filter(p => p.metodoPago === 'Efectivo')
            .reduce((acc, p) => acc + (Number(p.valorCobro) || 0), 0);
        const chipEfectivo = efectivoEmp > 0 ? ` · 💵 $${efectivoEmp.toLocaleString('es-CO')}` : '';

        const seccionDiv = document.createElement('div');
        seccionDiv.className = 'acordeon-seccion';
        seccionDiv.innerHTML = `
            <button type="button" class="acordeon-header" onclick="this.nextElementSibling.classList.toggle('oculto')">
                <span>${escaparHTML(emp.avatar || '👤')} <strong>${escaparHTML(emp.nombres)} ${escaparHTML(emp.apellidos)}</strong> (${escaparHTML(emp.sede)}) — ${pedidos.length} facturas${chipEfectivo}</span>
                <span>▼</span>
            </button>
            <div class="acordeon-body oculto">
                <div class="tabla-excel-container">
                    <table class="tabla-excel">
                        <thead><tr><th>Factura</th><th>Estado</th><th>Fecha/Hora</th><th>Cobro</th><th>Auditoría</th><th>Acción</th></tr></thead>
                        <tbody>
                            ${pedidos.map(p => {
                                const infoAud = clasificarFilaAuditoria(p, auditoria.grupos);
                                let estiloFila = '';
                                if (infoAud.tipo === 'Duplicado mismo empleado') estiloFila = 'background-color: rgba(239, 68, 68, 0.1);';
                                else if (infoAud.tipo === 'Compartida / Apoyo') estiloFila = 'background-color: rgba(245, 158, 11, 0.12);';

                                let claseEstado = 'status-entregado';
                                if (p.estado === 'En ruta') claseEstado = 'status-ruta';
                                if (p.estado === 'Novedad') claseEstado = 'status-novedad';

                                const badgeAud = infoAud.repeticiones > 1
                                    ? `<span class="badge-mini ${infoAud.claseBadge}">${infoAud.tipo} (${infoAud.repeticiones}x)</span>`
                                    : '<span style="color:#059669; font-size:11px; font-weight:600;">Única</span>';
                                const badgeMotivo = p.motivo ? `<span class="badge-mini badge-motivo">${escaparHTML(p.motivo)}</span>` : '';
                                const badgeOrigen = p.origen === 'Admin' ? '<span class="badge-mini badge-origen">Admin</span>' : '';
                                const txtObs = p.observacion ? `<br><small style="color:#B45309;">📝 ${escaparHTML(p.observacion)}</small>` : '';
                                const txtCobro = (Number(p.valorCobro) > 0)
                                    ? `$${Number(p.valorCobro).toLocaleString('es-CO')}<br><small style="color:var(--text-muted);">${escaparHTML(p.metodoPago || '—')}</small>`
                                    : '—';
                                const idEsc = escaparJS(p.id);

                                const btnAcciones = verAnulados
                                    ? `<button type="button" class="btn-accion-sm" style="background:#D1FAE5; color:#065F46;" onclick="restaurarPedido('${idEsc}')" title="Restaurar">↩️</button>
                                       <button type="button" class="btn-accion-sm" onclick="eliminarPedidoDefinitivo('${idEsc}')" title="Eliminar definitivo">❌</button>`
                                    : `<button type="button" class="btn-accion-sm" style="background:rgba(37,99,235,0.12); color:var(--primario);" onclick="editarFacturaAdmin('${idEsc}')" title="Editar factura">✏️</button>
                                       <button type="button" class="btn-accion-sm" onclick="anularPedido('${idEsc}')" title="Anular">🗑️</button>`;

                                return `<tr style="${estiloFila}">
                                    <td><strong>${escaparHTML(p.factura)}</strong>${badgeOrigen}${txtObs}</td>
                                    <td><span class="badge-status ${claseEstado}">${escaparHTML(p.estado || 'Entregado')}</span></td>
                                    <td>${escaparHTML(p.fechaExacta || `${p.fecha} ${formatearHoraPedido(p)}`)}</td>
                                    <td style="white-space:nowrap;">${txtCobro}</td>
                                    <td>${badgeAud}${badgeMotivo}</td>
                                    <td style="white-space:nowrap;">${btnAcciones}</td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
            </div>`;
        contenedor.appendChild(seccionDiv);
    });

    if (!hayRegistros) {
        contenedor.innerHTML = `<p class="text-small" style="text-align:center; padding:20px;">No hay registros ${verAnulados ? 'en la papelera' : 'con estos filtros'}.</p>`;
    }
}

function calcularResumenDiarioEmpleados() {
    const contenedor = document.getElementById('lista-productividad-diaria');
    if (!contenedor) return;

    const mapeo = {};
    domiciliosActivos().forEach(dom => {
        if (!mapeo[dom.fecha]) mapeo[dom.fecha] = {};
        const ced = String(dom.cedula);
        mapeo[dom.fecha][ced] = (mapeo[dom.fecha][ced] || 0) + 1;
    });

    const fechas = Object.keys(mapeo).sort((a, b) => b.localeCompare(a));
    if (fechas.length === 0) {
        contenedor.innerHTML = '<p class="text-small" style="text-align:center;">Sin registros todavía.</p>';
        return;
    }

    contenedor.innerHTML = fechas.map(fecha => {
        let totalDia = 0;
        const detalle = Object.keys(mapeo[fecha]).map(ced => {
            const cant = mapeo[fecha][ced];
            totalDia += cant;
            const emp = empleadosDB.find(e => String(e.cedula) === ced);
            const nombre = emp ? `${emp.nombres} ${emp.apellidos}` : `CC ${ced}`;
            return `<div style="display:flex; justify-content:space-between; padding:8px 0; border-bottom:1px solid var(--borde); font-size:13px;">
                <span>👤 <strong>${escaparHTML(nombre)}</strong></span>
                <span class="badge-status status-entregado">${cant} pedidos</span>
            </div>`;
        }).join('');

        return `<div class="acordeon-seccion">
            <button type="button" class="acordeon-header" onclick="this.nextElementSibling.classList.toggle('oculto')">
                <span>📅 <strong>${escaparHTML(fecha)}</strong> — ${totalDia} envíos</span>
                <span>▼</span>
            </button>
            <div class="acordeon-body oculto">${detalle}</div>
        </div>`;
    }).join('');
}

// --- RESPALDO JSON ---
function descargarRespaldoJSON() {
    const respaldo = {
        generadoEn: new Date().toISOString(),
        configuracion: configGlobal,
        empleados: empleadosDB,
        domicilios: domiciliosDB
    };
    const blob = new Blob([JSON.stringify(respaldo, null, 2)], { type: 'application/json' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Respaldo_Domicilios_${obtenerFechaLocal()}.json`;
    a.click();
    window.URL.revokeObjectURL(url);
}

// --- EXPORTAR EXCEL ---
async function exportarAExcel() {
    if (typeof ExcelJS === 'undefined') {
        return alert('No se pudo cargar la librería de Excel. Revisa tu conexión.');
    }

    const fechaInicio = document.getElementById('filtro-admin-inicio').value;
    const fechaFin = document.getElementById('filtro-admin-fin').value;
    const { filtrados, auditoria } = obtenerFiltradosReporte();

    if (filtrados.length === 0) return alert('No hay datos para exportar con los filtros actuales.');

    const wb = new ExcelJS.Workbook();
    const borde = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };

    const ws1 = wb.addWorksheet('Reporte Detallado');
    ws1.columns = [
        { header: 'FECHA', key: 'fecha', width: 14 },
        { header: 'HORA', key: 'hora', width: 10 },
        { header: 'FACTURA', key: 'factura', width: 18 },
        { header: 'EMPLEADO', key: 'empleado', width: 26 },
        { header: 'SEDE', key: 'sede', width: 15 },
        { header: 'ESTADO', key: 'estado', width: 14 },
        { header: 'OBSERVACION', key: 'observacion', width: 26 },
        { header: 'VALOR_COBRO', key: 'valorCobro', width: 15 },
        { header: 'METODO_PAGO', key: 'metodoPago', width: 20 },
        { header: 'AUDITORIA', key: 'auditoria', width: 24 },
        { header: 'REPETICIONES_DIA', key: 'repeticiones', width: 18 },
        { header: 'MOTIVO', key: 'motivo', width: 22 },
        { header: 'ORIGEN', key: 'origen', width: 12 }
    ];

    ws1.getRow(1).eachCell(cell => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F4E78' } };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.alignment = { horizontal: 'center' };
        cell.border = borde;
    });

    filtrados.forEach(dom => {
        const emp = empleadosDB.find(e => String(e.cedula) === String(dom.cedula));
        const infoAud = clasificarFilaAuditoria(dom, auditoria.grupos);
        const row = ws1.addRow({
            fecha: dom.fecha,
            hora: formatearHoraPedido(dom),
            factura: dom.factura,
            empleado: emp ? `${emp.nombres} ${emp.apellidos}` : `CC ${dom.cedula}`,
            sede: dom.sede || (emp ? emp.sede : 'N/A'),
            estado: dom.estado || 'Entregado',
            observacion: dom.observacion || '',
            valorCobro: Number(dom.valorCobro) || 0,
            metodoPago: dom.metodoPago || '',
            auditoria: infoAud.tipo,
            repeticiones: infoAud.repeticiones,
            motivo: dom.motivo || '',
            origen: dom.origen || 'Empleado'
        });

        let colorFondo = null;
        if (infoAud.tipo === 'Duplicado mismo empleado') colorFondo = 'FFFEE2E2';
        else if (infoAud.tipo === 'Compartida / Apoyo') colorFondo = 'FFFEF3C7';

        row.eachCell(cell => {
            cell.border = borde;
            if (colorFondo) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colorFondo } };
        });
    });

    const ws2 = wb.addWorksheet('Total Día');
    const cedulasUnicas = [...new Set(filtrados.map(d => String(d.cedula)))];
    const emps = cedulasUnicas.map(c => empleadosDB.find(e => String(e.cedula) === c) || { cedula: c, nombres: 'CC', apellidos: c });
    const dias = [...new Set(filtrados.map(d => d.fecha))].sort();

    ws2.getCell('A2').value = 'RANGO FECHAS';
    ws2.getCell('B2').value = `${fechaInicio} / ${fechaFin}`;
    ws2.getCell('A2').font = { bold: true };
    ['A2', 'B2'].forEach(ref => { ws2.getCell(ref).border = borde; });

    ws2.getCell('A4').value = 'FECHA';
    ws2.getColumn(1).width = 18;

    let colIdx = 2;
    emps.forEach(emp => {
        ws2.getCell(4, colIdx).value = `${emp.nombres} ${emp.apellidos}`;
        ws2.getColumn(colIdx).width = 24;
        colIdx++;
    });

    const colTotal = colIdx + 1;
    ws2.mergeCells(4, colTotal, 4, colTotal + 1);
    ws2.getCell(4, colTotal).value = 'TOTAL PERIODO';
    ws2.getColumn(colTotal).width = 24;
    ws2.getColumn(colTotal + 1).width = 15;

    ws2.getRow(4).eachCell({ includeEmpty: false }, cell => {
        cell.font = { bold: true };
        cell.alignment = { horizontal: 'center' };
        cell.border = borde;
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAEAEA' } };
    });

    let fila = 5;
    dias.forEach(dia => {
        const cF = ws2.getCell(fila, 1);
        cF.value = dia;
        cF.border = borde;
        let c = 2;
        emps.forEach(emp => {
            const celda = ws2.getCell(fila, c);
            celda.value = filtrados.filter(d => d.fecha === dia && String(d.cedula) === String(emp.cedula)).length;
            celda.border = borde;
            c++;
        });
        fila++;
    });

    let filaTot = 5;
    emps.forEach(emp => {
        const cN = ws2.getCell(filaTot, colTotal);
        cN.value = `${emp.nombres} ${emp.apellidos}`;
        cN.border = borde;
        const cS = ws2.getCell(filaTot, colTotal + 1);
        cS.value = filtrados.filter(d => String(d.cedula) === String(emp.cedula)).length;
        cS.border = borde;
        filaTot++;
    });

    const cGL = ws2.getCell(filaTot, colTotal);
    cGL.value = 'TOTAL GENERAL';
    cGL.font = { bold: true };
    cGL.border = borde;
    const cGV = ws2.getCell(filaTot, colTotal + 1);
    cGV.value = filtrados.length;
    cGV.font = { bold: true };
    cGV.border = borde;

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Reporte_${fechaInicio}_al_${fechaFin}.xlsx`;
    a.click();
    window.URL.revokeObjectURL(url);
}

// --- BORRADO MASIVO CON RESPALDO AUTOMÁTICO ---
function solicitarPurgarPedidos() {
    if (!auth) return alert('Autenticación no disponible.');
    const clave = prompt('⚠️ ALERTA:\nSe descargará primero un respaldo JSON y luego se eliminarán todos los pedidos de forma permanente.\n\nEscribe tu contraseña de administrador para confirmar:');
    if (!clave) return;

    const user = auth.currentUser;
    if (!user || !user.email) return alert('No hay sesión activa.');

    auth.signInWithEmailAndPassword(user.email, clave)
        .then(() => {
            if (confirm(`¿Seguro que deseas borrar los ${domiciliosDB.length} pedidos?`)) {
                descargarRespaldoJSON();
                ejecutarBorradoMasivo();
            }
        })
        .catch(() => alert('Contraseña incorrecta. Acción cancelada.'));
}

async function ejecutarBorradoMasivo() {
    if (domiciliosDB.length === 0) return alert('No hay pedidos para borrar.');
    try {
        const ids = domiciliosDB.map(p => p.id);
        for (let i = 0; i < ids.length; i += 400) {
            const batch = db.batch();
            ids.slice(i, i + 400).forEach(id => batch.delete(db.collection('domicilios').doc(id)));
            await batch.commit();
        }
        alert('Respaldo descargado y registros eliminados.');
    } catch (err) {
        alert('Error borrando historial: ' + err.message);
    }
}