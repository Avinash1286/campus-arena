# Campus Arena permissions checklist

Campus Arena is an independent browser game for two to eight players. The project owner confirmed the permissions needed to publish the full map for link access. That confirmation applies to this browser release. Keep supporting records private and review the scope for any other uses. The upstream [MIT licence](../LICENSE) allows modification, redistribution and commercial use of the contributors’ own code, documentation and model. No separate approval from those contributors is needed for those uses. Include the full licence and copyright notice in source and distributed builds, and keep the [upstream exclusions](../NOTICE.md) visible.

## Before sharing a build

- [ ] **Review each excluded work.** Obtain written permission from the relevant rights holder for use outside the original project, or remove or replace the work. This applies to a friends-only build too. A public source repository also distributes the assets it contains.

| What to check | Where it appears | Whom to ask |
| --- | --- | --- |
| Names and emblems of Thapathali Campus, the Institute of Engineering and Tribhuvan University | [Gate signs](../src/campus/grounds/gate.py), [monument](../src/campus/buildings/facades.py), [building signs](../src/campus/buildings/), [page metadata](../src/game/head.html) and [preview](../src/game/preview.jpg) | Ask each institution who may license its name and emblem. |
| Street and study wall paintings, including redrawings | [Street murals](../src/campus/art/street_murals.py), [figures](../src/campus/art/mural_people.py), [line work](../src/campus/art/mural_lines.py) and [study mural](../src/campus/art/study_mural.py) | Ask the campus to identify the artists or current copyright holders. Verify who controls adaptations. |
| Statues, temple tiles and photo-derived images or colours | [prints.jpg](../assets/textures/prints.jpg), [relief_tint.png](../assets/textures/relief_tint.png), colours in [saraswati_mesh.npz](../assets/textures/saraswati_mesh.npz), [relief](../src/campus/art/relief.py) and [temple](../src/campus/buildings/temple.py) | Ask the custodians to identify the creators or rights holders. Check rights to the underlying designs and photographs separately. |

- [ ] **Discuss the setting.** If the campus remains recognizable, seek written feedback or sign-off from its administration on the multiplayer combat setting. This is a prudent step separate from the MIT licence. Explain the gameplay, show representative screenshots and avoid implying endorsement. Confirm who can authorize each work separately.
- [ ] **Record the scope privately.** Keep a register outside Git with each item, version or screenshot, rights holder and authority, date, written grant, permitted uses, territories, expiry, credit, fees and restrictions. Mark unanswered requests as pending. Recheck terms before public release or monetization.
- [ ] **Check the release itself.** Rebuild and inspect the scene, page, downloadable files and promotional images. The [game build](../src/game/build.py) packages the picture sheet even when it is hidden in the scene. Verify credits and licences for new assets too.

## Permission request template

> Hello [name], I’m developing Campus Arena, an unofficial multiplayer first-person shooter based on a 3D campus model. I’d like to use [work, screenshot and proposed changes] in [specific game context]. Do you control these rights, or could you direct me to the right person?
>
> May we reproduce, adapt and display this work in friends-only tests and publicly distribute it in the browser game, downloadable builds and promotional screenshots or videos? We also request [commercial use and planned revenue model] and [source asset redistribution, if intended] for [territory and duration]. Please confirm in writing which uses you approve, your authority to grant them, and any required credit, fees or restrictions. Thank you.
