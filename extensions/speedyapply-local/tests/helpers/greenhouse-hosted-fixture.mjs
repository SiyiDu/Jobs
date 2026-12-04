export const hostedForm = `
  <form class="global-search"><label>Search<input name="search"></label></form>
  <h1>Example Engineer</h1>
  <form id="job_application_form" class="job_application_form" action="/bin/greenhouse/submitForm">
    ${["first_name", "last_name", "email", "phone"]
      .map(
        (name) => `
      <div class="job_application_form_question text_question">
        <label class="job_application_form_label" for="${name}">${name.replaceAll("_", " ")} *</label>
        <input id="${name}" name="${name}" class="mandatory">
      </div>`,
      )
      .join("")}
    <div class="job_application_form_question multi_value_single_select_question">
      <label class="job_application_form_label" for="question_1">Select your track *</label>
      <div class="select_dropdown_select_container"><select name="question_1" class="mandatory">
        <option value="">Please Select</option><option value="10">Research</option><option value="11">Engineering</option>
      </select></div>
    </div>
    <div class="job_application_form_question file_question">
      <label class="job_application_form_label" for="resume">Resume/CV *</label>
      <input id="resume" name="resume" type="file"><label for="resume">Attach file</label>
      <div hidden><textarea name="resume_text"></textarea></div>
      <div class="file_upload_info_container hidden">Resume.pdf</div>
    </div>
    <div class="job_application_form_question file_question">
      <label class="job_application_form_label" for="cover_letter">Cover Letter</label>
      <input id="cover_letter" name="cover_letter" type="file"><label for="cover_letter">Attach file</label>
      <div class="file_upload_info_container hidden">Resume.pdf</div>
    </div>
    <div class="job_application_form_question">
      ${["Preferred subjects", "Preferred tools"]
        .map(
          (question, index) => `
        <label class="job_application_form_label">${question}</label>
        <div class="multivalueselect">
          <div class="job_application__field-wrapper"><input type="checkbox" id="Other" name="${index}1"><label for="Other">Other</label></div>
          <div class="job_application__field-wrapper"><input type="checkbox" id="Skip" name="${index}2"><label for="Skip">Prefer not to answer</label></div>
        </div>`,
        )
        .join("")}
    </div>
    <div class="compliance"><div class="job_application_form_question">
      <label class="job_application_form_label">Gender</label>
      <div class="select_dropdown_select_container"><select name="gender"><option value="">Please Select</option><option value="1">Male</option><option value="2">Female</option></select></div>
    </div></div>
    <input name="id" type="hidden" value="123">
    <div class="submit_button_container"><button type="submit">Submit</button></div>
  </form>`;

const education = [
  ["schools-School", "School"],
  ["Degree", "Degree"],
  ["Discipline", "Discipline"],
];
const required = '<span class="required">*</span>';
const typeahead = (id, label, name = "", mandatory = true) => `
  <div class="control typeahead">
    <label class="labell" for="${id}">${label}${mandatory ? required : ""}</label>
    <div class="typeahead-control">
      <input id="${id}" ${name ? `name="${name}"` : ""} class="typeahead-input"
        role="combobox" aria-autocomplete="list" aria-controls="${id}-listbox"
        aria-expanded="false" placeholder="Select...">
      <button type="button" aria-label="Toggle ${label} options"></button>
    </div>
  </div>`;

export const hostedOptionalTypeaheads = [
  "Event follow-up",
  "Voluntary question A",
  "Voluntary question B",
  "Voluntary question C",
  "Voluntary question D",
]
  .map((label, index) => typeahead(`gh-extra-${index}`, label, "", false))
  .join("");

export const hostedTypeaheadForm = `
  <form class="global-search"><label>Search<input name="search"></label><button type="submit">Search</button></form>
  <form class="gh-apply-form">
    ${["first_name", "last_name", "email", "phone"]
      .map(
        (name) => `<label for="gh-${name}">${name}${required}</label>
          <input id="gh-${name}" name="${name}">`,
      )
      .join("")}
    ${typeahead("gh-country_short_name", "Country", "country_short_name")}
    <div class="field">
      <label for="gh-resume">Resume/CV${required}</label>
      <div class="control"><span>Upload a file</span><input id="gh-resume" type="file" name="resume"></div>
      <div class="control"><span>Or paste as text</span><textarea name="resume_text"></textarea></div>
    </div>
    <input type="file" name="cover_letter" aria-label="Cover Letter">
    <section>
      <h3>Education</h3>
      ${[0, 1]
        .map(
          (index) => `<div class="education-row">
            ${education
              .map(([field, label]) =>
                typeahead(
                  `gh-edu-${field === "schools-School" ? "" : "select-"}${index}-${field}`,
                  label,
                ),
              )
              .join("")}
          </div>`,
        )
        .join("")}
    </section>
    <button type="submit">Submit application</button>
  </form>`;

export function mountHostedTypeaheads(doc, optionsFor) {
  const win = doc.defaultView;
  for (const input of doc.querySelectorAll(".typeahead-input")) {
    let committed = "";
    let request;
    const menu = doc.createElement("div");
    menu.id = input.getAttribute("aria-controls");
    menu.className = "typeahead-menu";
    menu.setAttribute("role", "listbox");
    const close = () => {
      win.clearTimeout(request);
      input.value = committed;
      input.setAttribute("aria-expanded", "false");
      menu.remove();
    };
    const show = () => {
      const labels = optionsFor(input, input.value);
      menu.replaceChildren(
        ...labels.map((label) => {
          const option = doc.createElement("button");
          option.type = "button";
          option.setAttribute("role", "option");
          option.setAttribute("aria-selected", String(committed === label));
          option.textContent = label;
          option.addEventListener("click", () => {
            committed = label;
            close();
          });
          return option;
        }),
      );
      input.setAttribute("aria-expanded", "true");
      input.closest(".typeahead").append(menu);
    };
    input.addEventListener("click", show);
    input.addEventListener("input", () => {
      win.clearTimeout(request);
      request = win.setTimeout(show, 20);
    });
    input.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
  }
}
