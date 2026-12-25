# Kitsune Router

**Your models. Your routes.**

เกตเวย์ AI แบบ local-first ที่เป็นกลางต่อผู้ให้บริการ ดูแลและสนับสนุนโดย [ByKitsune](https://bykitsune.com) คุณเลือกโมเดล บัญชี และลำดับ fallback ได้เอง ไม่ต้องมีบัญชี ByKitsune หรือซื้อ API แบบโฮสต์ คำขอยังส่งไปยัง upstream ที่ตั้งค่าไว้ จึงไม่ใช่การประมวลผลแบบออฟไลน์

[English](../README.md) · [คลังโค้ด](https://github.com/ByKitsune/kitsune-router) · [การเปลี่ยนแปลง](../CHANGELOG.md) · [การย้ายข้อมูล](../docs/MIGRATION.md)

## สถานะและการติดตั้ง

**Kitsune Router 1.1.2** เผยแพร่แล้วบน [GitHub](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) และ[คลังแพ็กเกจ npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) ใช้ **Bun 1.4.4 ขึ้นไป** ทั้งตอนติดตั้งและใช้งาน ตรวจสอบด้วย `bun --version` ไม่รองรับการติดตั้งด้วย Node.js หรือ npm แล้ว

สาขา `master` ของรุ่น JavaScript มีการแก้ไขเพิ่มเติมหลังแท็ก 1.1.2 แม้หมายเลขเวอร์ชันจะยังเหมือนเดิม การแก้ไขเหล่านี้ยังไม่ได้ออกเป็นรุ่นใหม่หรือนำขึ้นระบบใช้งานจริง หากต้องการลอง ให้รันจากซอร์สและจดรหัส commit ที่ใช้

**หากมีข้อมูลเดิม** ให้หยุดเกตเวย์ โปรแกรมช่วย และทุกโปรเซสที่เขียนลง SQLite ก่อนติดตั้ง สำรอง `DATA_DIR` **ทั้งไดเรกทอรี** พร้อมไฟล์ความลับที่เก็บแยกไว้ แล้วทำตาม[ขั้นตอนอัปเกรด](../docs/audit/2026-12-22-js-router.md#updating-a-running-source-installation) อย่าสร้างคีย์ใหม่ตามขั้นตอนสำหรับการติดตั้งครั้งแรก

### การติดตั้ง

เรียกใช้รุ่นที่เผยแพร่แล้วบนเครื่องนี้เท่านั้น โดยไม่ต้องติดตั้งแบบ global:

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

หรือติดตั้งแบบ global ตามด้านล่าง Bun จะเรียกสคริปต์ติดตั้งเฉพาะแพ็กเกจที่เชื่อถือ ก่อนอนุญาตให้ตรวจสอบ `postinstall` ซึ่งเตรียมข้อมูลส่วนตัวและแพ็กเกจสำหรับไอคอนในถาดระบบ

```bash
bun add -g @bykitsune/router@1.1.2
kitsune-router --check-install
kitsune-router --host 127.0.0.1
```

`--check-install` ตรวจไฟล์เซิร์ฟเวอร์โดยไม่เปิดเกตเวย์ หากไม่ระบุ `--host 127.0.0.1` เครื่องอื่นอาจเชื่อมต่อเข้ามาได้

### เริ่มใช้ซอร์สโค้ดครั้งแรก

ตัวอย่างนี้ใช้ POSIX shell เพื่อเปิดเซิร์ฟเวอร์สำหรับพัฒนา เลือกไดเรกทอรีที่ยังไม่มี `kitsune-router.source.env` ก่อนโคลนซอร์ส ต่างจาก CLI ตรงที่ `next dev` ไม่สร้างคีย์ให้อัตโนมัติ ต้องมี `JWT_SECRET` ที่สุ่มอย่างน้อย 32 ตัวอักษรจึงจะล็อกอินได้ สร้างไฟล์นี้เพียงครั้งเดียวนอกคลังโค้ด เก็บไว้เป็นความลับและใช้ไฟล์เดิมเมื่อเริ่มใหม่ อย่าเผยแพร่หรือ commit ไฟล์นี้

```bash
git clone https://github.com/ByKitsune/kitsune-router.git
cd kitsune-router
# อย่าเก็บข้อมูลลับไว้ในคลังโค้ดหรือไฟล์ที่บิลด์แล้ว
kitsune_env="$(dirname "$PWD")/kitsune-router.source.env"
bun - "$kitsune_env" "$PWD/.data" <<'BUN'
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const values = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  API_KEY_SECRET: randomBytes(32).toString("hex"),
  MACHINE_ID_SALT: randomBytes(32).toString("hex"),
  INITIAL_PASSWORD: randomBytes(24).toString("hex"),
  DATA_DIR: process.argv[3],
};
try {
  writeFileSync(process.argv[2], Object.entries(values).map(([key, value]) =>
    `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx", mode: 0o600 });
} catch (error) {
  if (error.code !== "EEXIST") throw error; // ไม่เขียนทับไฟล์เดิม
}
BUN
chmod 600 "$kitsune_env"
bun install --frozen-lockfile
bun run check:deps
bun --env-file="$kitsune_env" run dev --hostname 127.0.0.1
```

สำหรับ[การใช้งานจริงจากซอร์ส](../docs/INSTALLATION.md#source-checkout) ให้ใช้ `bun run build` โดยไม่รวมไฟล์ความลับ แล้วเริ่มด้วย `HOSTNAME=127.0.0.1 bun --env-file="$kitsune_env" .next/standalone/custom-server.js` ต้องใช้พาธเต็มสำหรับ `DATA_DIR` เพราะเซิร์ฟเวอร์จะเปลี่ยนไดเรกทอรีทำงาน

## การเชื่อมต่อ

1. ตั้ง `INITIAL_PASSWORD` ที่เดายากก่อนเปิดให้เข้าถึง ไปที่ `http://localhost:20128/dashboard` แล้วเชื่อมต่อบัญชีที่คุณมีสิทธิ์ใช้ใน **Providers**
2. **Google อาจระงับหรือปิดบัญชีถาวร** หากใช้ OAuth ของ Gemini CLI หรือ Antigravity ผ่านเกตเวย์ของบุคคลที่สาม ทั้งสองตัวเลือกปิดไว้ตามค่าเริ่มต้นและต้อง[ยอมรับความเสี่ยงอย่างชัดเจนตอนเริ่มเซิร์ฟเวอร์](../docs/audit/2026-12-22-js-router.md#google-oauth-risk)
3. ที่ **Endpoint → API Keys** สร้างหรือคัดลอก**คีย์ API ของเกตเวย์** ไปเก็บในตัวแปร `KITSUNE_ROUTER_API_KEY` ของไคลเอนต์ อย่าส่งคีย์ของผู้ให้บริการหรือโทเค็น OAuth ให้ไคลเอนต์ การตั้งตัวแปรไม่ได้สร้างคีย์ใหม่
4. ตั้ง Base URL เป็น `http://localhost:20128/v1` แล้วเรียก `GET /v1/models` ด้วยคีย์เกตเวย์แบบ Bearer เลือก ID ให้ตรงกับรายการหรือใช้ชื่อคอมโบที่สร้างไว้ `/api/health` ไม่ยืนยันสิทธิ์ใช้โมเดล การทดสอบโมเดลจริงอาจมีค่าใช้จ่าย

คำสั่งคือ **`kitsune-router`** ส่วนรหัสผู้ให้บริการในไคลเอนต์คือ **`kitsunerouter`** ตัวอย่างไฟล์ `~/.codex/config.toml` ของ Codex:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

`my-route` ไม่ใช่โมเดลที่มีให้ตั้งแต่ต้น ให้สร้างคอมโบชื่อนี้ก่อนหรือแทนด้วย ID โมเดลที่ใช้งานได้ สำหรับ Claude Code ให้ตั้ง `ANTHROPIC_BASE_URL=http://localhost:20128` และใช้คีย์เกตเวย์เป็น `ANTHROPIC_AUTH_TOKEN` โดย Claude Code จะเติม `/v1/messages` เอง ตรวจสอบการเปลี่ยนแปลงเพื่อไม่ให้ทับการตั้งค่าอื่น [ตัวอย่างการเชื่อมต่อ](../docs/INTEGRATIONS.md)

## ผู้ให้บริการ ByKitsune อย่างเป็นทางการ

ในซอร์สปัจจุบัน รายชื่อผู้ให้บริการเน้น ByKitsune ในฐานะผู้ให้บริการอย่างเป็นทางการ แต่ไม่ได้เปลี่ยนลำดับการส่งคำขอของคุณ หากต้องการใช้ ให้เลือก **Providers → Connect ByKitsune** เพิ่มคีย์จาก[หน้าจัดการคีย์ ByKitsune](https://bykitsune.com/dashboard?tab=keys) แล้วเลือก **Fetch Models** เกตเวย์ยืนยันตัวตนแบบ Bearer กับ `https://api.bykitsune.com/v1` ในไคลเอนต์ให้ระบุเส้นทาง `bykitsune/<model-id>` ตามรายการที่ดึงมา

## การเปลี่ยนแปลงใน `master` หลังรุ่น 1.1.2

- **พักบัญชีชั่วคราว:** ไปที่ **Providers → Edit Connection → Pause routing until** แล้วเลือกเวลาในอนาคตตามเขตเวลาของเบราว์เซอร์ ล้างค่าเพื่อยกเลิกการพักก่อนกำหนด การพักจะมีผลต่อการเลือกบัญชีสำหรับคำขอใหม่เท่านั้น ไม่ยกเลิกงานที่ส่งไปแล้วและไม่ลบข้อจำกัดอื่นของบัญชี
- **ตรวจสอบคำขอที่ล้มเหลว:** หากเปิดบันทึกรายละเอียดไว้ก่อนเกิดปัญหา ให้ตามลิงก์จาก **Console log** ไปที่ **Usage → Details** แล้วค้นหา `x-request-id` ให้ตรงทุกตัวรวมถึงตัวพิมพ์เล็กและใหญ่ เพื่อดู[แต่ละครั้งที่ลองและเส้นทางของคอมโบ](../docs/OPERATIONS.md#trace-a-failed-request) ส่วนนี้เก็บข้อมูลประกอบคำขอ ไม่ใช่คลังพรอมป์
- **ป้องกันการเสียเงินซ้ำ:** HTTP 200 ไม่ได้แปลว่าสตรีมจบสมบูรณ์เสมอ หากไม่แน่ใจว่าผู้ให้บริการรับงานแล้วหรือยัง ให้ตรวจประวัติก่อนส่งซ้ำ อย่าเปลี่ยนบัญชีเพื่อส่งคำขอที่ถูกปฏิเสธด้วยเหตุผลด้านสิทธิ์หรือนโยบายอีกครั้ง
- **ยกเว้นการบีบอัดเฉพาะงาน:** ใน [Token Saver](../docs/OPERATIONS.md#token-saver-scope) เลือกคอมโบและฟังก์ชันที่ต้องการข้าม กฎมีผลกับคอมโบที่ซ้อนกันด้วย แต่จะไม่เปิดฟังก์ชันที่ปิดอยู่

## การย้ายข้อมูลและความปลอดภัย

เก็บค่าเดิมของ `JWT_SECRET`, `API_KEY_SECRET`, `MACHINE_ID_SALT` และพาธเต็มของ `DATA_DIR` สำรอง `db/data.sqlite`, `secrets.json`, `machine-id`, `auth/` และ `mitm/` ด้วย การส่งออกฐานข้อมูลอย่างเดียวไม่พอ อย่าเปลี่ยน salt หรือใบรับรองรากที่เชื่อถืออยู่เพียงเพราะเปลี่ยนชื่อโปรแกรม

ถ้ากำหนด `DATA_DIR` ไว้ เกตเวย์จะใช้ตำแหน่งนั้นโดยไม่ย้ายข้อมูล หากไม่ได้กำหนดไว้ ระบบอาจย้ายข้อมูลจาก `~/.zenrouter` หรือ `~/.9router` ที่หยุดทำงานแล้วไปยัง `~/.kitsune-router` (บน Windows อยู่ใต้ `%APPDATA%`) โดยตรวจความสอดคล้องของสแนปชอต SQLite และไฟล์ที่คัดลอก เก็บต้นฉบับไว้และไม่เขียนทับข้อมูลปลายทาง หาก Linux จำกัดสิทธิ์จนตรวจสอบเจ้าของโปรเซสไม่ได้ อย่าข้ามข้อผิดพลาด ให้หยุดและสำรองข้อมูลก่อน แล้วตั้ง `DATA_DIR` ให้ชี้ไปที่เดิมหรือขอให้ผู้ดูแลระบบตรวจสอบ

รุ่น 1.1.2 ใช้ `bun:sqlite` และ[สคีมา 8](../docs/MIGRATION.md#schema-8-client-keys-in-usage-records) เตรียมพื้นที่สำหรับสแนปชอตก่อนอัปเกรด ประวัติการใช้งานจะปิดบังคีย์ไคลเอนต์บางส่วน แต่ไฟล์ตั้งค่าและข้อมูลสำรองเก่าอาจยังมีคีย์เต็ม การแก้ไขใน `master` ไม่เปลี่ยนเวอร์ชันสคีมา ราคาใหม่ไม่เปลี่ยนค่าใช้จ่ายย้อนหลังโดยอัตโนมัติ ดูตัวอย่างใน **Usage → Update usage estimates** ก่อนยืนยัน ตัวเลขประมาณการไม่ใช่ใบแจ้งหนี้ และไม่ทราบราคาไม่ได้แปลว่าฟรี

**Docker:** ตรวจสิทธิ์ดึงอิมเมจ แท็ก และ digest ของ `ghcr.io/bykitsune/kitsune-router` สำหรับ `linux/amd64` แยกต่างหาก การเผยแพร่แพ็กเกจ npm ไม่ได้ยืนยันว่ามีอิมเมจหรือดึงได้โดยไม่ลงชื่อเข้าใช้ เมานต์โวลุ่มเดิมที่ `DATA_DIR` เดิม (ค่าเริ่มต้น `/app/data` หรือพาธเต็มที่คุณกำหนด) การเข้าถึงจากภายนอกต้องใช้ HTTPS พร้อมการยืนยันตัวตน ไม่มีบริการ Kitsune แบบโฮสต์ให้โดยปริยาย และยกเลิกการซิงค์คลาวด์เดิมแล้ว [Docker](../DOCKER.md) · [ติดตั้ง](../docs/INSTALLATION.md) · [การดูแลระบบ](../docs/OPERATIONS.md)

ตัวแปรใหม่ใช้ `KITSUNE_ROUTER_*` และส่วนหัวเพิ่มเติมใช้ `x-kitsune-router-*` ส่วน `/v1/*` และพอร์ต 20128 ไม่เปลี่ยน อย่าพึ่งพาชื่อคำสั่งหรือรหัสผู้ให้บริการเก่า ผลการบีบอัดขึ้นกับงาน ไม่รับประกันเปอร์เซ็นต์ที่ประหยัดได้ โควตาไม่จำกัด หรือการให้บริการตลอดเวลา ยังต้องปฏิบัติตามสิทธิ์ ข้อจำกัดภูมิภาค และเงื่อนไขของผู้ให้บริการ

## บันทึกการเผยแพร่รุ่นก่อน

**1.1.1:** [GitHub Release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [แพ็กเกจ npm](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [Docker 1.1.1](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md#run-111)

### ประวัติรุ่นเดือนพฤศจิกายน 2026

- **1.0.8** เผยแพร่บน npm, GitHub Release และ GHCR ทางการ [บันทึกการเผยแพร่](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md) ระบุผลตรวจความสมบูรณ์ ที่มา และผลติดตั้งและรันแพ็กเกจสาธารณะ การเผยแพร่และรันบน GHCR ตรวจสอบโดยลงชื่อเข้าใช้ ส่วนคำขอสิทธิ์ดึงแบบไม่ระบุตัวตนได้ HTTP 401 ซึ่งไม่ยืนยันการตั้งค่าการมองเห็นแพ็กเกจ รุ่นนี้เก็บแพ็กเกจที่ SQLite และถาดระบบต้องใช้ไว้ได้ครบ [การอนุมัติสคริปต์ npm 11.17](../docs/audit/33-1.0.6-publication-and-registry-verification-2026-11-05.md#npm-1117-review-and-transaction-scope) ในขณะนั้นใช้ครั้งเดียวกับการติดตั้งรุ่นนั้นแบบ global
- **1.0.7** เผยแพร่จาก `b7f77d07` บน npm, GHCR และ GitHub Release แต่การติดตั้ง SQLite และถาดระบบต่อกันด้วย `--no-save` ลบแพ็กเกจที่อีกฝ่ายต้องใช้ ระหว่างการซ่อมแซมตอนเริ่มแบบออฟไลน์ ระบบยังไม่พร้อมภายใน 30 วินาที ผลนี้ไม่ได้พิสูจน์ว่าฐานข้อมูลเสียหายถาวร แท็กและไฟล์ที่เผยแพร่ยังคงเดิม

### ผลการเผยแพร่ก่อนหน้านั้น

- **1.0.2** (`65c8b97d`): ทดสอบผ่าน 9,041 ข้าม 100 และไม่ล้มเหลว การกู้คืน `40485038668` เผยแพร่ GHCR `1.0.2` และ `latest` การตรวจ digest ที่มา และ SPDX แบบลงชื่อเข้าใช้ รวมถึงการทดสอบอิมเมจที่เผยแพร่แยกต่างหากผ่านทั้งหมด ขณะนั้นแพ็กเกจยังเป็นส่วนตัว เจ้าของเลือก Public แต่ยังไม่ยืนยันว่าเปลี่ยนสำเร็จ การขอสิทธิ์แบบไม่ระบุตัวตนได้ HTTP 401 ส่วน npm ได้ E403 และคลังสาธารณะตอบ HTTP 404 ยังไม่ยืนยันการเปลี่ยนโทเค็น ไม่มี GitHub Release หรือการนำขึ้นระบบใช้งานจริง [หลักฐาน 1.0.2](../releases/RELEASE_NOTES_v1.0.2.md)
- **[1.0.1](../releases/RELEASE_NOTES_v1.0.1.md)** (`74583402`) ผ่าน SSH/CI แต่การตรวจ GHCR ล้มเหลวก่อนเข้าสู่ระบบและส่งอิมเมจ จึงไม่มีอิมเมจทางการ การเผยแพร่ npm ล้มเหลวโดยไม่ทราบสาเหตุ คลังสาธารณะตอบ HTTP 404 เมื่อ 2026-10-27 และไม่มี GitHub Release ส่วน **1.0.0** (`390a6567`) ไม่ได้เผยแพร่บน npm หรือ GHCR หลังทดสอบการย้ายข้อมูลไม่ผ่าน ไม่มีการย้ายแท็ก การแก้นาฬิกาทดสอบและการวินิจฉัย npm ไม่เปลี่ยนลำดับหรือการปฏิเสธเมื่อยืนยันเจ้าของไม่ได้ในระบบจริง ผลเก่าไม่ยืนยัน 1.0.2 และยังเก็บที่มาของรุ่น 0.x ไว้

## เครดิตและสิทธิ์การใช้งาน

ขอบคุณผู้เขียน/ผู้ร่วมพัฒนา ZenRouter/9Router รวมถึง Joy และ [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman), [Ponytail](https://github.com/DietrichGebert/ponytail) คงประกาศลิขสิทธิ์และที่มาทางประวัติศาสตร์ไว้ MIT: [LICENSE](../LICENSE)
