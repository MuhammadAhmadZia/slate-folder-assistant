<a href="https://muhammadahmadzia.github.io/slate-folder-assistant/"><img src="images/banner.png" alt="Slate Folder Assistant: finds what is missing or wrong in your Slate course folder, and corrects it with you. For the faculty of CS and IT, University of Lahore."></a>

<p align="center">
  <a href="https://muhammadahmadzia.github.io/slate-folder-assistant/Slate-Folder-Assistant.zip"><img src="images/button-download.png" height="52" alt="Download the extension"></a>&nbsp;
  <a href="https://muhammadahmadzia.github.io/slate-folder-assistant/docs/Slate-Folder-Assistant-Guide.pdf"><img src="images/button-guide.png" height="52" alt="Read the guide (PDF)"></a>&nbsp;
  <a href="https://muhammadahmadzia.github.io/slate-folder-assistant/#try"><img src="images/button-try.png" height="52" alt="Try the name checker"></a>
</p>

A free Chrome extension for the **faculty of CS & IT, University of Lahore**. It opens beside Slate, checks your course folder against the department's guidelines for theory and lab folders, and helps you complete it. These guidelines keep course files as **NCEAC**, the computing accreditation council of **HEC Pakistan**, asks for them.

<table><tr><td width="44%"><img src="images/demo.gif" alt="A tour: check the course, fix a name, upload a file"></td><td>

**In one press it can**

- show what is completed and what is not
- **fix all** that needs no new file: wrong names, checked exam papers that other students can see, missing announcement text
- put a file in the right folder and week, with the right name

**Before it saves anything it checks**

- is this the right document?
- is it of this semester, section and course?
- do the dates fit?

**For a new, empty Slate** it asks for one thing at a time until the folder is complete.

</td></tr></table>

## Install

You need Google Chrome on a computer. It takes about three minutes, once.

1. **[Download the zip](https://muhammadahmadzia.github.io/slate-folder-assistant/Slate-Folder-Assistant.zip)** and unzip it. Keep the folder in a place where it can stay.
2. Type `chrome://extensions` in Chrome.
3. Switch on **Developer mode** at the top right.
4. Press **Load unpacked** and choose the folder.
5. Open a course on Slate, click the blue folder icon, and press **Check this course**.

The [guide (PDF)](docs/Slate-Folder-Assistant-Guide.pdf) shows every step with pictures.

## Open what you want to see

<details>
<summary><b>Fix all with one press</b></summary>
<br>
Everything that needs no new file, for lecture and lab together. You see every new name before you press, and Undo all takes the names and the hiding back.
<br><br>
<img src="images/fixall.png" width="350" alt="The list of what can be fixed without uploading, with the button Fix all"> <img src="images/fixdone.png" width="350" alt="The result, with Undo all">
</details>

<details>
<summary><b>How it corrects a name</b></summary>
<br>
A folder named "Finals" is found, the official name is shown, and one press changes it on Slate. Undo brings the old name back.
<br><br>
<img src="images/fix-before.png" width="360" alt="The folder Finals with its right name"> <img src="images/fix-after.png" width="360" alt="The folder after one press">
</details>

<details>
<summary><b>How it adds a missing file</b></summary>
<br>
Press Upload now, or drop the file on the item. With your own MehwarGPT key the file is read and checked, and goes to Slate by itself when everything fits.
<br><br>
<img src="images/missing.png" width="360" alt="A missing item with the button Upload now"> <img src="images/uploaded.png" width="360" alt="The file is saved with the right name">
</details>

<details>
<summary><b>How it stops a wrong file</b></summary>
<br>
You see what does not fit. You can still save it, but the item stays "not completed" until the right file is there.
<br><br>
<img src="images/stopped.png" width="360" alt="A file of another course and semester is stopped">
</details>

<details>
<summary><b>Notifications and settings</b></summary>
<br>
The bell shows messages of the Slate Monitoring team and changes of the requirements. The gear holds your MehwarGPT key, which stays in your Chrome.
<br><br>
<img src="images/bell.png" width="360" alt="Notifications"> <img src="images/settings.png" width="360" alt="Settings">
</details>

<details>
<summary><b>Your files, your password, your students</b></summary>
<br>

- It works in your own Slate page with your own login. It never sees your password.
- Slate changes only when you press a button.
- Announcement text that you type (your name, office, email, counselling hours, TAI, batch coordinator) stays in your Chrome, so that it can be offered again in your next course. The class schedule is not kept.
- Files go only to Slate. If you add a MehwarGPT key, their text is also read by the university's MehwarGPT.
- Files recognised as checked copies or marks are not sent to MehwarGPT when you upload them.
- Records for the monitoring team are switched off. If the team switches them on, the panel says so. They hold the state of each item, file names, file fingerprints and a coded mark of the internet connection, never the files, students' names or marks, or your key.
- To stop misuse, broken or far too many messages to the records address may be logged for up to 90 days with their internet address, rough place and browser. Normal use of the extension is not in that log.
</details>

<details>
<summary><b>Where the rules come from</b></summary>
<br>
From an open list: <a href="https://github.com/MuhammadAhmadZia/slate-rules">slate-rules</a>. It holds what is needed now and every official name. When the team changes it, every extension follows by itself.
</details>

## Good to know

This is made by a member of the faculty for colleagues. It is not an official product of the University of Lahore, NCEAC or HEC. The check is automatic and can make mistakes, so please look at your folder before a deadline. If a result looks wrong, visit the Slate Monitoring team.

<br>
<a href="https://ahmadzia.com/?utm_source=slate-assistant&utm_medium=github"><img src="images/promo.png" alt="Muhammad Ahmad Zia: consulting, 30+ free open-source tools and green AI research. ahmadzia.com"></a>

<p align="center">Developed by <a href="https://ahmadzia.com">Muhammad Ahmad Zia</a> · <a href="https://github.com/MuhammadAhmadZia">More free tools</a> · If this saves you time, please give it a star ★</p>
