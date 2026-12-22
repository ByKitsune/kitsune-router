//! OpenAI-style audio upload. Parse once, retain only one bounded file and a
//! small set of text options. Construct a fresh multipart boundary upstream.
use super::{http, Request, Response};
use bytes::Bytes;
use reqwest::multipart::{Form, Part};
use std::convert::Infallible;

pub(super) struct Audio {
    pub model: String,
    file: Bytes,
    name: String,
    mime: String,
    fields: Vec<(String, String)>,
}
fn invalid() -> Response {
    http::failure(
        400,
        "invalid_request",
        "Expected a multipart audio file and one model",
    )
}
impl Audio {
    pub async fn read(req: Request) -> Result<Self, Response> {
        let ct = req
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(invalid)?;
        let boundary = multer::parse_boundary(ct).map_err(|_| invalid())?;
        let raw = http::read(req.into_body(), 32 << 20).await?;
        let stream = futures_util::stream::once(async move { Ok::<_, Infallible>(raw) });
        let mut multipart = multer::Multipart::new(stream, boundary);
        let mut file = None;
        let mut model = None;
        let mut fields = vec![];
        let mut remaining = 256 * 1024;
        while let Some(part) = multipart.next_field().await.map_err(|_| invalid())? {
            let key = part.name().ok_or_else(invalid)?.to_owned();
            if fields.len() >= 64 || key.len() > 128 || key.chars().any(char::is_control) {
                return Err(invalid());
            }
            if key == "file" && file.is_none() {
                let name = part
                    .file_name()
                    .ok_or_else(invalid)?
                    .rsplit(['\\', '/'])
                    .next()
                    .ok_or_else(invalid)?
                    .to_string();
                if name.is_empty() || name.len() > 256 || name.contains(['"', '\n', '\r', '\0']) {
                    return Err(invalid());
                }
                let mime = part
                    .content_type()
                    .map(|m| m.to_string())
                    .unwrap_or_else(|| "application/octet-stream".into());
                file = Some((name, mime, part.bytes().await.map_err(|_| invalid())?));
            } else {
                if part.file_name().is_some() || key == "file" {
                    return Err(invalid());
                }
                let data = part.bytes().await.map_err(|_| invalid())?;
                if data.len() > remaining {
                    return Err(invalid());
                }
                remaining -= data.len();
                let value = std::str::from_utf8(&data)
                    .map_err(|_| invalid())?
                    .to_string();
                if key == "model" {
                    if model.replace(value).is_some() {
                        return Err(invalid());
                    }
                } else {
                    fields.push((key, value));
                }
            }
        }
        let (name, mime, file) = file.ok_or_else(invalid)?;
        Ok(Self {
            model: model.ok_or_else(invalid)?,
            name,
            mime,
            file,
            fields,
        })
    }
    pub fn form(&self, model: &str) -> anyhow::Result<Form> {
        let part = Part::stream_with_length(self.file.clone(), self.file.len() as u64)
            .file_name(self.name.clone())
            .mime_str(&self.mime)?;
        let mut form = Form::new()
            .text("model", model.to_owned())
            .part("file", part);
        for (k, v) in &self.fields {
            form = form.text(k.clone(), v.clone())
        }
        Ok(form)
    }
}
