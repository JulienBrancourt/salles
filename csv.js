// Traitement d'un fichier CSV :
//   1. les 2 premières lignes sont supprimées
//   2. la ligne suivante devient l'en-tête du tableau
//   3. le reste s'affiche dans un tableau filtrable
//
// Tout se passe dans le navigateur : le fichier n'est envoyé nulle part.

const CSV_LIGNES_IGNOREES = 2; // nombre de lignes à supprimer en début de fichier
const CSV_MAX_CHOIX = 25; // au-delà, une colonne est filtrée par saisie de texte (avec un bouton « (vide) » si elle a des cellules vides)
const CSV_VIDE = "\u0001"; // valeur interne de l'option « (vide) » des listes

/* ---------- Lecture et analyse du fichier ---------- */

// UTF-8 d'abord ; si le fichier n'en est pas (export Excel, Windows-1252), on retombe dessus.
function csvDecode(buffer) {
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
	} catch (e) {
		return new TextDecoder("windows-1252").decode(buffer);
	}
}

// Séparateur (virgule, point-virgule ou tabulation) déduit de la ligne d'en-tête,
// en ignorant ce qui est entre guillemets.
function csvDetectDelimiter(text) {
	const lines = text.split(/\r?\n/);
	const line = lines[CSV_LIGNES_IGNOREES] || lines[0] || "";
	let best = ",";
	let bestCount = 0;
	for (const delimiter of [",", ";", "\t"]) {
		let count = 0;
		let quoted = false;
		for (const c of line) {
			if (c === '"') quoted = !quoted;
			else if (c === delimiter && !quoted) count++;
		}
		if (count > bestCount) {
			best = delimiter;
			bestCount = count;
		}
	}
	return best;
}

// Analyse CSV (guillemets, guillemets doublés, retours à la ligne dans un champ).
function csvParse(text, delimiter) {
	const records = [];
	let row = [];
	let field = "";
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quoted) {
			if (c === '"') {
				if (text[i + 1] === '"') {
					field += '"';
					i++;
				} else quoted = false;
			} else field += c;
		} else if (c === '"') {
			quoted = true;
		} else if (c === delimiter) {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && text[i + 1] === "\n") i++;
			row.push(field);
			records.push(row);
			row = [];
			field = "";
		} else {
			field += c;
		}
	}
	if (field !== "" || row.length) {
		row.push(field);
		records.push(row);
	}
	return records;
}

// Texte du fichier → { headers: [...], rows: [[...], ...] }
function csvToTable(text) {
	const records = csvParse(text, csvDetectDelimiter(text)).slice(CSV_LIGNES_IGNOREES);
	if (records.length < 2) {
		throw new Error(
			`Le fichier doit contenir au moins ${CSV_LIGNES_IGNOREES + 2} lignes : ${CSV_LIGNES_IGNOREES} lignes ignorées, l'en-tête, puis les données.`,
		);
	}
	const [head, ...body] = records;
	if (head.every((cell) => cell.trim() === "")) {
		throw new Error(`La ligne d'en-tête (ligne ${CSV_LIGNES_IGNOREES + 1}) est vide.`);
	}
	const rows = body.filter((row) => row.some((cell) => cell.trim() !== ""));
	const width = rows.reduce((max, row) => Math.max(max, row.length), head.length);
	return {
		headers: Array.from(
			{ length: width },
			(_, i) => (head[i] || "").trim() || `Colonne ${i + 1}`,
		),
		rows: rows.map((row) =>
			Array.from({ length: width }, (_, i) => (row[i] || "").trim()),
		),
	};
}

// Minuscules et sans accents : « Écrit » est trouvé en tapant « ecrit »
function csvNormalize(text) {
	return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

/* ---------- Interface ---------- */

function csvInit() {
	const $ = (id) => document.getElementById(id);
	const fileInput = $("csvFile");
	const errorBox = $("dataError");
	const tools = $("csvTools");
	const fieldsBox = $("csvFields");
	const searchInput = $("searchInput");
	const resetButton = $("resetButton");
	const status = $("csvStatus");
	const result = $("csvResult");
	const headRow = $("csvTable").querySelector("thead tr");
	const body = $("csvTable").querySelector("tbody");
	const collator = new Intl.Collator("fr", { numeric: true, sensitivity: "base" });

	let data = null; // { headers, rows: [{ cells, norm, all }] }
	let fileName = "";
	let controls = []; // un champ de filtre par colonne utile

	const showError = (message) => {
		errorBox.textContent = message;
		errorBox.hidden = !message;
	};

	// Un filtre par colonne : liste si peu de valeurs différentes, saisie de texte sinon.
	// Une colonne qui n'a qu'une seule valeur ne filtre rien : pas de champ.
	function buildControls() {
		fieldsBox.replaceChildren();
		controls = [];
		data.headers.forEach((name, i) => {
			const values = [...new Set(data.rows.map((row) => row.cells[i]))];
			if (values.length < 2) return;

			const hasEmpty = values.includes("");

			let field;
			let emptyButton = null;
			if (values.length <= CSV_MAX_CHOIX) {
				field = document.createElement("select");
				field.add(new Option(`${name} (tous)`, ""));
				if (hasEmpty) field.add(new Option("(vide)", CSV_VIDE)); // juste après « tous », en tête des choix
				values
					.filter((v) => v !== "")
					.sort(collator.compare)
					.forEach((v) => field.add(new Option(v, v)));
				field.className = "field";
				field.setAttribute("aria-label", name);
				fieldsBox.append(field);
			} else {
				field = document.createElement("input");
				field.type = "text";
				field.placeholder = name;
				field.autocomplete = "off";
				field.className = "field";
				field.setAttribute("aria-label", name);
				if (hasEmpty) {
					// Saisie de texte + bouton « (vide) » pour n'afficher que les cellules vides
					emptyButton = document.createElement("button");
					emptyButton.type = "button";
					emptyButton.className = "btn csv-empty";
					emptyButton.textContent = "(vide)";
					emptyButton.title = `Afficher uniquement les lignes où « ${name} » est vide`;
					emptyButton.setAttribute("aria-label", `${name} : afficher uniquement les cellules vides`);
					emptyButton.setAttribute("aria-pressed", "false");
					emptyButton.addEventListener("click", () => {
						const on = emptyButton.getAttribute("aria-pressed") !== "true";
						emptyButton.setAttribute("aria-pressed", String(on));
						field.disabled = on;
						render();
					});
					const group = document.createElement("span");
					group.className = "csv-field-group";
					group.append(field, emptyButton);
					fieldsBox.append(group);
				} else {
					fieldsBox.append(field);
				}
			}
			controls.push({ col: i, isList: field.tagName === "SELECT", field, emptyButton });
		});
	}

	function buildTable() {
		headRow.replaceChildren(
			...data.headers.map((name) => {
				const th = document.createElement("th");
				th.scope = "col";
				th.textContent = name;
				return th;
			}),
		);
	}

	function render() {
		const query = csvNormalize(searchInput.value.trim());
		// Chaque filtre actif devient { col, mode, value } : mode « empty », « exact » (liste) ou « text »
		const active = [];
		for (const c of controls) {
			if (c.emptyButton && c.emptyButton.getAttribute("aria-pressed") === "true") {
				active.push({ col: c.col, mode: "empty" });
			} else if (c.isList) {
				if (c.field.value === CSV_VIDE) active.push({ col: c.col, mode: "empty" });
				else if (c.field.value !== "") active.push({ col: c.col, mode: "exact", value: c.field.value });
			} else if (c.field.value.trim() !== "") {
				active.push({ col: c.col, mode: "text", value: csvNormalize(c.field.value.trim()) });
			}
		}

		const matches = (row, f) =>
			f.mode === "empty"
				? row.cells[f.col] === ""
				: f.mode === "exact"
					? row.cells[f.col] === f.value
					: row.norm[f.col].includes(f.value);

		const shown = data.rows.filter(
			(row) => (!query || row.all.includes(query)) && active.every((f) => matches(row, f)),
		);

		const fragment = document.createDocumentFragment();
		for (const row of shown) {
			const tr = document.createElement("tr");
			row.cells.forEach((cell, i) => {
				const td = document.createElement("td");
				td.dataset.name = data.headers[i]; // libellé affiché dans la vue « cartes » sur mobile
				td.textContent = cell;
				tr.append(td);
			});
			fragment.append(tr);
		}
		if (!shown.length) {
			const tr = document.createElement("tr");
			const td = document.createElement("td");
			td.className = "empty";
			td.colSpan = data.headers.length;
			td.textContent = "Aucune ligne ne correspond aux filtres.";
			tr.append(td);
			fragment.append(tr);
		}
		body.replaceChildren(fragment);

		const total = data.rows.length;
		status.textContent = `${fileName} : ${shown.length} ligne${shown.length > 1 ? "s" : ""} affichée${shown.length > 1 ? "s" : ""} sur ${total}`;
	}

	async function load(file) {
		showError("");
		try {
			const table = csvToTable(csvDecode(await file.arrayBuffer()));
			data = {
				headers: table.headers,
				rows: table.rows.map((cells) => {
					const norm = cells.map(csvNormalize);
					return { cells, norm, all: norm.join("\n") };
				}),
			};
			fileName = file.name;
			searchInput.value = "";
			buildControls();
			buildTable();
			tools.hidden = false;
			result.hidden = false;
			render();
		} catch (error) {
			data = null;
			tools.hidden = true;
			result.hidden = true;
			status.textContent = "";
			showError(error.message || "Impossible de lire ce fichier.");
		}
	}

	fileInput.addEventListener("change", () => {
		if (fileInput.files[0]) load(fileInput.files[0]);
	});

	// Les listes et les champs texte déclenchent tous « input »
	tools.addEventListener("input", () => data && render());

	resetButton.addEventListener("click", () => {
		searchInput.value = "";
		for (const c of controls) {
			c.field.value = "";
			c.field.disabled = false;
			c.emptyButton?.setAttribute("aria-pressed", "false");
		}
		if (data) render();
	});
}

if (typeof document !== "undefined") csvInit();
if (typeof module !== "undefined") module.exports = { csvDecode, csvParse, csvToTable, csvDetectDelimiter };