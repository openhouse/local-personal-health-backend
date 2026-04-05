import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DB } from './db';

export type ArtifactInput = {
  sourceApp: string;
  sourceSurface: string;
  captureMethod: string;
  captureConfidence: number;
  capturedAt: string;
  artifactType: string;
  contentMime: string;
  bytes: Buffer;
  subdir: string;
  meta?: Record<string, unknown>;
};

export function persistRawArtifact(db: DB, rootDir: string, input: ArtifactInput): number {
  const hash = crypto.createHash('sha256').update(input.bytes).digest('hex');
  const ext = guessExt(input.artifactType, input.contentMime);
  const artifactDir = path.join(rootDir, input.subdir);
  fs.mkdirSync(artifactDir, { recursive: true });
  const filePath = path.join(artifactDir, `${hash}${ext}`);
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, input.bytes, { flag: 'wx' });
  }

  const result = db.prepare(`
    INSERT INTO raw_artifacts (
      source_app, source_surface, capture_method, capture_confidence, captured_at,
      artifact_type, artifact_path, content_hash, content_mime, meta_json
    ) VALUES (@source_app,@source_surface,@capture_method,@capture_confidence,@captured_at,@artifact_type,@artifact_path,@content_hash,@content_mime,@meta_json)
  `).run({
    source_app: input.sourceApp,
    source_surface: input.sourceSurface,
    capture_method: input.captureMethod,
    capture_confidence: input.captureConfidence,
    captured_at: input.capturedAt,
    artifact_type: input.artifactType,
    artifact_path: filePath,
    content_hash: hash,
    content_mime: input.contentMime,
    meta_json: input.meta ? JSON.stringify(input.meta) : null
  });
  return Number(result.lastInsertRowid);
}

function guessExt(type: string, mime: string): string {
  if (type === 'json' || mime.includes('json')) return '.json';
  if (type === 'xml' || mime.includes('xml')) return '.xml';
  if (type === 'fit') return '.fit';
  if (type === 'tcx') return '.tcx';
  if (type === 'zip') return '.zip';
  return '.bin';
}
