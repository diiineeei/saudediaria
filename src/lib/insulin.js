import { API_BASE, getDateFromRecord, todayKey } from "./glucose";

const PRESCRIPTION_URL = `${API_BASE}/api/prescricao/mary`;
const INSULIN_URL = `${API_BASE}/api/insulina/mary`;

// Momentos de aplicação (as chaves são as mesmas da API).
export const INSULIN_MOMENTS = [
    { key: "antes_cafe", label: "Antes do café", short: "Café", icon: "☕", meal: "café da manhã" },
    { key: "antes_almoco", label: "Antes do almoço", short: "Almoço", icon: "🍽️", meal: "almoço" },
    { key: "antes_jantar", label: "Antes do jantar", short: "Jantar", icon: "🌙", meal: "jantar" },
    { key: "22h", label: "Às 22h", short: "22h", icon: "🛏️", meal: null },
    { key: "23h", label: "Às 23h", short: "23h", icon: "🛏️", meal: null },
];
const NIGHT_KEYS = ["23h", "22h"];

/** Horário da dose da noite usado pela receita (23h ou 22h; padrão 22h). */
export const nightMoment = (prescription) => {
    const used = new Set([
        ...(prescription?.basal?.doses || []).map((d) => d.moment),
        ...Object.keys(prescription?.basal?.scales || {}),
    ]);
    return NIGHT_KEYS.find((k) => used.has(k)) || "22h";
};

/** Momentos mostrados na calculadora: café, almoço, jantar e o horário da noite da receita. */
export const momentsFor = (prescription) => {
    const night = nightMoment(prescription);
    return INSULIN_MOMENTS.filter((m) => m.meal || m.key === night);
};
export const INSULIN_MOMENT_BY_KEY = Object.fromEntries(INSULIN_MOMENTS.map((m) => [m.key, m]));

/** Momento provável pelo horário atual (só pré-seleciona; ela pode trocar). */
export const momentForNow = (date = new Date(), night = "22h") => {
    const mins = date.getHours() * 60 + date.getMinutes();
    if (mins >= 4 * 60 && mins < 10 * 60 + 30) return "antes_cafe";
    if (mins >= 10 * 60 + 30 && mins < 16 * 60) return "antes_almoco";
    if (mins >= 16 * 60 && mins < 21 * 60) return "antes_jantar";
    return night;
};

const fmtUnits = (n) => (Number.isInteger(n) ? String(n) : String(n).replace(".", ","));
export const formatUnits = (n) => `${fmtUnits(n)} ${n === 1 ? "unidade" : "unidades"}`;

/**
 * Procura a faixa da receita para a glicemia.
 * { status: "ok", units, range } — dentro de uma faixa (range pode ter note e extra);
 * { status: "below" | "above" | "gap", min, max } — fora da tabela (a receita não indica dose);
 * { status: "missing" } — sem glicemia.
 */
export function doseFromScale(scale, glucose) {
    const g = Number(glucose);
    if (glucose === "" || glucose === null || glucose === undefined || !Number.isFinite(g) || g <= 0) return { status: "missing" };
    const range = scale.find((f) => g >= f.min && g <= f.max);
    const min = scale[0].min;
    const max = scale[scale.length - 1].max;
    if (range) return { status: "ok", units: range.units, range };
    if (g < min) return { status: "below", min, max };
    if (g > max) return { status: "above", min, max };
    return { status: "gap", min, max }; // valor entre faixas (ex.: decimal)
}

const sortedScale = (scale) => [...(scale || [])].sort((a, b) => a.min - b.min);

/**
 * Calcula as doses da receita para um momento.
 * - rapida: resultado de doseFromScale, ou null se a receita não tiver rápida nesse momento;
 * - basal: { status: "fixed", units } para dose fixa, resultado de doseFromScale quando a dose
 *   depende da glicemia, ou null se a receita não tiver basal nesse momento;
 * - needsGlucose: se alguma dose do momento depende da glicemia.
 */
export function calculateDoses(prescription, moment, glucose) {
    if (!prescription) return { basal: null, rapida: null, rapidaScale: [], basalScale: [], needsGlucose: false };
    const rapidaScale = sortedScale(prescription.rapida?.scales?.[moment]);
    const basalScale = sortedScale(prescription.basal?.scales?.[moment]);
    const fixed = prescription.basal?.doses?.find((d) => d.moment === moment);

    const rapida = rapidaScale.length ? doseFromScale(rapidaScale, glucose) : null;
    let basal = null;
    if (basalScale.length) basal = doseFromScale(basalScale, glucose);
    else if (fixed) basal = { status: "fixed", units: fixed.units };

    return { basal, rapida, rapidaScale, basalScale, needsGlucose: rapidaScale.length > 0 || basalScale.length > 0 };
}

const apiError = async (response, fallback) => {
    const text = await response.text().catch(() => "");
    if (response.status === 404 && /page not found/i.test(text)) {
        return new Error("A insulina ainda não está disponível: falta publicar a atualização da API.");
    }
    try {
        return new Error(JSON.parse(text).error || fallback);
    } catch {
        return new Error(text || fallback);
    }
};

/** Receita salva no banco, ou null se ainda não houver. */
export async function fetchPrescription() {
    const response = await fetch(PRESCRIPTION_URL);
    if (response.status === 404) {
        const text = await response.clone().text().catch(() => "");
        if (/page not found/i.test(text)) throw await apiError(response, "");
        return null;
    }
    if (!response.ok) throw await apiError(response, "Não foi possível carregar a receita.");
    return response.json();
}

export async function savePrescription(prescription) {
    const response = await fetch(PRESCRIPTION_URL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prescription),
    });
    if (!response.ok) throw await apiError(response, "Não foi possível salvar a receita.");
    return response.json();
}

export async function fetchApplications() {
    const response = await fetch(`${INSULIN_URL}/list`);
    if (!response.ok) throw await apiError(response, "Não foi possível carregar as aplicações.");
    const json = await response.json();
    return Array.isArray(json) ? json : [];
}

export async function createApplication(data) {
    const response = await fetch(INSULIN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw await apiError(response, "Não foi possível registrar a aplicação.");
    return response.json();
}

export async function updateApplication(id, data) {
    const response = await fetch(`${INSULIN_URL}/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
    });
    if (!response.ok) throw await apiError(response, "Não foi possível salvar.");
    return response.json();
}

export async function deleteApplication(id) {
    const response = await fetch(`${INSULIN_URL}/${encodeURIComponent(id)}`, { method: "DELETE" });
    if (!response.ok) throw await apiError(response, "Não foi possível excluir.");
}

export const todayApplications = (apps) => apps.filter((a) => getDateFromRecord(a) === todayKey());
