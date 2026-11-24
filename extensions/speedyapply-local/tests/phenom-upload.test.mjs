import test from "node:test";
import assert from "node:assert/strict";
import { adapterPage, profile } from "./helpers/adapter-run.mjs";

for (const acknowledged of [false, true])
  test(
    "Phenom resume receives its own acknowledgement: " + acknowledged,
    async (t) => {
      const h = await adapterPage(t, {
        site: "phenom",
        html: '<main><a class="downloadFile">Download cover letter</a><form><label>Upload Resume<input type="file" id="resumefiles"></label><input type="hidden" id="resumeBucketId"><label>First name<input id="firstName"></label></form></main>',
        waitCap: 40,
      });
      let uploads = 0;
      h.w.jobsUploadResume = (_resume, find) => {
        assert.equal(find(), h.doc.querySelector("#resumefiles"));
        uploads++;
        if (acknowledged)
          h.w.setTimeout(
            () =>
              h.doc
                .querySelector("#resumeBucketId")
                .setAttribute("value", "new-receipt"),
            4,
          );
        return find();
      };
      const result = await h.w.phenomFillPersonalInformation({
        ...profile,
        resumeData: { fileName: "resume.pdf", resumeBase64: "Zml4dHVyZQ==" },
      });
      assert.equal(uploads, 1);
      assert.equal(
        h.value("#firstName"),
        acknowledged ? profile.nameData.firstName : "",
      );
      if (!acknowledged) assert.equal(result.hold, "resume_upload_unconfirmed");
    },
  );
