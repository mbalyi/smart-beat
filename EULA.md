SMART BEAT END USER LICENSE AGREEMENT

Version 1.2, 25 November 2026

This text was written for a free application released from the European
Union. It is not legal advice, and it has not yet been reviewed by a lawyer.
The points that need review are listed in docs/licensing.md ("Legal
review"). Smart Beat is not offered commercially.

This End User License Agreement ("Agreement") is between you and Mark Balyi
("Licensor") and governs your use of the Smart Beat application as released
by Licensor, including its updates and documentation (the "Software"). By
installing or using the Software you agree to this Agreement. If you do not
agree, do not install or use the Software.

1. WHAT THIS AGREEMENT COVERS
   This Agreement covers the official installers published on
   https://github.com/mbalyi/smart-beat/releases and the application they
   install. It does not cover the source code. The source code is licensed
   separately under the PolyForm Noncommercial License 1.0.0 (see LICENSE),
   and commercial use of the source code, or of a build made from it, is
   not offered (see NONCOMMERCIAL-USE.md). Nothing in this Agreement widens
   or narrows that source licence.

2. LICENSE GRANT
   Licensor grants you a free, worldwide, non-exclusive, non-transferable
   license to install and use the Software on devices you own or control,
   for personal use, learning and research. The Software is provided free
   of charge and is not offered for commercial use: you must not use it
   for a business, in a paid service (for example paid lessons or paid
   studio work that rely on it), inside a company, or to earn money with
   it. What you create with the Software is yours: this Agreement does not
   restrict what you do with your own music, scores and recordings.

   The optional AI models (see clause 5) may only be used on music you own
   or have the rights to use. You confirm this when you download a model.
   You must not use a model on music you have no rights to, and you
   indemnify the model's authors and Licensor against claims arising from
   use that does not follow this clause.

3. RESTRICTIONS
   Except where this Agreement, the source licence or mandatory law allows
   it, you may not:
   (a) sell, rent, lease or sublicense the Software;
   (b) redistribute the Software, except by sharing the unmodified official
       installer free of charge;
   (c) modify the official binaries, or rebrand, repackage or bundle them
       into another product or service;
   (d) remove or alter any copyright, trademark or license notice.
   These restrictions do not limit what mandatory law allows you to do,
   for example decompiling for interoperability under Article 6 of
   Directive 2009/24/EC, or replacing an LGPL-licensed library as its
   licence allows.

4. THIRD-PARTY COMPONENTS
   The Software contains open-source components licensed under their own
   terms, listed in the Software under Help > Open-Source Licenses. Nothing
   in this Agreement limits the rights those licenses give you. Where such a
   license conflicts with this Agreement, that license prevails for the
   component concerned. SoundFonts, fonts and other content shipped with the
   Software are covered in the same way.

5. AI FEATURES AND MODELS
   Optional AI features may use models that are downloaded separately or
   run on a server. The MuScriptor model is never part of the Software and
   is not hosted by Licensor: you download it yourself from Hugging Face,
   its terms (CC BY-NC 4.0) are shown and must be accepted before the
   download, and you are responsible for your use of it. Each model has its own license, which is shown before
   download or first use. Licensor does not claim any rights in what you create with the AI
   features. Licensor cannot guarantee that AI-generated music is original
   or free of third-party rights, so check it before you publish it.

6. YOUR CONTENT AND PRIVACY
   You keep all rights to the music, scores and recordings you create or
   open with the Software. The Software processes your files on your own
   device, unless you choose a feature that sends audio to a server, which
   says so before it sends anything.

   The Software counts, anonymously, how often its features are used (for
   example Loop, Metronome or Export), per day, together with the version of
   the Software, your operating system and the installer type. The counts
   contain no identifier, no file names and no content. They are sent to a
   server operated by Licensor and kept for six months. You can switch this
   off at any time in Help > Settings. Details: docs/analytics.md in the
   source repository.

   When the Software fails with an unexpected error or crashes, or an
   action you started fails, it sends a crash report, unless you have
   switched this off. Crash reports are
   on by default, and you can switch them off at any time in Help >
   Settings > Send crash reports; your choice is kept when the Software is
   updated, and nothing more is sent once it is off. A report holds only
   the kind of error, the program's own stack trace (names of the
   Software's own functions and its own file and line numbers), the
   version of the Software and your operating system family (macOS,
   Windows or Linux). For an action that failed it also holds the name of
   the action and the text of the error, from which names, file names,
   folders, addresses and tokens are removed on your computer first. It
   never holds your songs, tabs, recordings, file names, folder names,
   user name or any address or token, and the Software never records your
   screen, never
   makes screenshots and never records sessions. The reports are sent to
   Sentry (sentry.io), a service Licensor uses to receive them, in its
   European data region. Like any internet request, sending a report
   shows your IP address to the receiving server; the report itself does
   not contain it. A version of the Software built without the Sentry
   addresses sends nothing. Details: docs/crash-reports.md in the source
   repository.

   Help > Report a Bug sends what you write, and the details you choose to
   attach, only when you press Send. It becomes a public issue on GitHub,
   filed through a server operated by Licensor, so leave out anything
   private. Details: docs/feedback.md in the source repository.

   Practice together never sends your tab or audio to Licensor. The host's
   computer sends the tab straight to the other computers (up to ten
   players in all), as a Guitar Pro file, and no audio is sent: each
   computer makes its own sound. Room codes are not counted. Over the
   internet, the Software contacts a meeting service operated by Licensor.
   It sees a room code and a random guest id (made by the app, so a guest
   that comes back is recognised), passes on short setup messages, and
   deletes the room ten minutes after the host was last heard, and at the
   latest after twelve hours. The Software also contacts a public STUN
   server (Cloudflare) to find your public address. The other players can
   see that address. Details: docs/practice-together.md in the source
   repository.

7. UPDATES
   The Software checks for a new version at most once a day, and when you
   choose Help > Check for Updates. It downloads and installs an update
   only after you confirm it. An update is covered by this Agreement unless
   it comes with different terms, which will be shown to you first. You are
   not obliged to install updates, but older versions may stop receiving
   fixes.

8. TERMINATION
   You may stop using the Software at any time by uninstalling it. This
   license ends if you materially breach this Agreement and do not stop the
   breach within 30 days after Licensor asks you to. When the license ends
   you must stop using the Software and delete it. Sections 4, 6, 9, 10 and
   11 continue to apply after it ends.

9. WARRANTY
   The Software is provided free of charge and "as is". To the extent the
   law allows, Licensor gives no warranty that the Software is free of
   errors, fits a particular purpose or will always be available. If you
   are a consumer, this does not limit any rights you have under the
   mandatory consumer law of the country where you live, including the
   rules on digital content in Directive (EU) 2019/770 where they apply.

10. LIABILITY
    Licensor is not liable for indirect or consequential loss, or for loss
    of data you could have prevented by keeping backups, except where the
    law does not allow this to be excluded. Nothing in this Agreement limits
    liability for death or personal injury caused by negligence, for fraud,
    for intent or gross negligence, or any other liability that cannot be
    limited under the law that applies.

11. GOVERNING LAW AND DISPUTES
    This Agreement is governed by the law of the Netherlands, excluding the
    United Nations Convention on Contracts for the International Sale of
    Goods. Disputes are decided by the competent court in the Netherlands.
    If you are a consumer living in another country of the European Union
    or the European Economic Area, you also keep the protection of the
    mandatory consumer law of that country, and you may bring a claim in
    the courts where you live.

12. CHANGES TO THIS AGREEMENT
    Licensor may publish a new version of this Agreement with a new version
    of the Software. The version number and date at the top show which
    version applies. A new version applies only to Software versions
    released with it.

13. CONTACT
    Questions about this Agreement, licensing or privacy:
    smart-beat@outlook.com
