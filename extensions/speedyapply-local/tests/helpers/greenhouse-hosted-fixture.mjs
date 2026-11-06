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
