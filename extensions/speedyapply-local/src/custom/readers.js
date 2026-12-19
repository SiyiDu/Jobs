import { initializeAshbyControls } from "./ashby-controls.js";
import { initializeOracleControls } from "./oracle-controls.js";
import {
  JobsPlatformConfig,
  initializePlatformConfig,
} from "./platform-config.js";
import {
  JobsControlFields,
  initializeControlFields,
} from "./control-fields.js";
import { initializeAshbySavedControls } from "./ashby-saved-controls.js";
import { initializeGreenhouseControls } from "./greenhouse-controls.js";
import {
  JobsWorkdayControls,
  initializeWorkdayControls,
} from "./workday-controls.js";
import { initializeIcimsControls } from "./icims-controls.js";
import { initializeSuccessfactorsControls } from "./successfactors-controls.js";
import { initializeRichTextControls } from "./rich-text-controls.js";
import { initializeSelect2MultipleControls } from "./select2-multiple-controls.js";
import { initializeMenuControls } from "./menu-controls.js";
import { initializeLegacySelectControls } from "./legacy-select-controls.js";
import { initializeAtsChoiceControls } from "./ats-choice-controls.js";
import { initializeShadowControls } from "./shadow-controls.js";
import { initializeTagControls } from "./tag-controls.js";
import { initializeDisclosureControls } from "./disclosure-controls.js";
import { initializeAriaControls } from "./aria-controls.js";
import { initializeTeslaControls } from "./tesla-controls.js";
import { initializeTextDateControls } from "./text-date-controls.js";

export { JobsControlFields, JobsPlatformConfig };
export function initializeReaders(page, recordedChoices = undefined) {
  initializeAshbyControls();
  initializeAshbySavedControls();
  initializeOracleControls();
  initializePlatformConfig({
    get JobsControlFields() {
      return JobsControlFields;
    },
    get JobsWorkdayControls() {
      return JobsWorkdayControls;
    },
  });
  initializeControlFields(page, recordedChoices);
  initializeGreenhouseControls();
  initializeWorkdayControls();
  initializeIcimsControls();
  initializeSuccessfactorsControls();
  initializeRichTextControls();
  initializeSelect2MultipleControls();
  initializeMenuControls();
  initializeLegacySelectControls();
  initializeAtsChoiceControls();
  initializeShadowControls();
  initializeTagControls();
  initializeDisclosureControls();
  initializeAriaControls();
  initializeTeslaControls();
  initializeTextDateControls();
}
