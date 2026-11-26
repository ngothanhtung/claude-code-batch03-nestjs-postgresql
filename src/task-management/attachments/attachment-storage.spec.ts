import { join, resolve } from 'node:path';
import {
  canonicalMimeType,
  decodeOriginalName,
  isAllowedDeclaredType,
  localPathFor,
  matchesSignature,
  publicUrlFor,
  sanitizeFileName,
  uploadRoot,
} from './attachment-storage';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const PDF = Buffer.from('%PDF-1.7\n');
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0]);
const RAR = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]);
const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

describe('attachment-storage', () => {
  describe('isAllowedDeclaredType', () => {
    it.each([
      ['report.pdf', 'application/pdf'],
      ['Spec.DOCX', 'application/octet-stream'],
      [
        'data.xlsx',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ],
      ['archive.zip', 'application/x-zip-compressed'],
      ['archive.rar', 'application/x-rar-compressed'],
      ['photo.jpg', 'image/jpeg'],
    ])('accepts %s (%s)', (name, mime) => {
      expect(isAllowedDeclaredType(name, mime)).toBe(true);
    });

    it.each([
      ['run.exe', 'application/octet-stream'],
      ['icon.svg', 'image/svg+xml'],
      ['page.html', 'text/html'],
      ['noext', 'application/pdf'],
      ['photo.png', 'text/html'], // allowed extension, wrong declared type
    ])('rejects %s (%s)', (name, mime) => {
      expect(isAllowedDeclaredType(name, mime)).toBe(false);
    });
  });

  describe('matchesSignature', () => {
    it('accepts content matching the extension', () => {
      expect(matchesSignature('a.png', PNG)).toBe(true);
      expect(matchesSignature('a.pdf', PDF)).toBe(true);
      expect(matchesSignature('a.docx', ZIP)).toBe(true);
      expect(matchesSignature('a.zip', ZIP)).toBe(true);
      expect(matchesSignature('a.rar', RAR)).toBe(true);
      expect(matchesSignature('a.xls', OLE)).toBe(true);
    });

    it('rejects content not matching the extension', () => {
      expect(matchesSignature('a.png', PDF)).toBe(false);
      expect(matchesSignature('a.pdf', Buffer.from('<script>'))).toBe(false);
      expect(matchesSignature('a.exe', PNG)).toBe(false);
    });
  });

  it('normalises the MIME type by extension', () => {
    expect(canonicalMimeType('x.JPG')).toBe('image/jpeg');
    expect(canonicalMimeType('x.rar')).toBe('application/vnd.rar');
  });

  it('re-decodes UTF-8 names that multer read as latin1', () => {
    const latin1 = Buffer.from('Báo cáo.pdf', 'utf8').toString('latin1');
    expect(decodeOriginalName(latin1)).toBe('Báo cáo.pdf');
    expect(decodeOriginalName('plain.pdf')).toBe('plain.pdf');
  });

  describe('sanitizeFileName', () => {
    it('strips directories, reserved/control characters and leading dots', () => {
      expect(sanitizeFileName('../../etc/passwd.pdf')).toBe('passwd.pdf');
      expect(sanitizeFileName('C:\\temp\\a<b>.pdf')).toBe('ab.pdf');
      expect(sanitizeFileName('..hidden.png')).toBe('hidden.png');
      expect(sanitizeFileName('a\u0000b\nc.zip')).toBe('abc.zip');
    });

    it('caps the length but keeps the extension', () => {
      const name = sanitizeFileName(`${'x'.repeat(300)}.pdf`);
      expect(name).toHaveLength(200);
      expect(name.endsWith('.pdf')).toBe(true);
    });

    it('never returns an empty name', () => {
      expect(sanitizeFileName('...')).toBe('file');
    });
  });

  describe('localPathFor', () => {
    it('maps an uploaded file URL inside the upload root', () => {
      const url = publicUrlFor(7, 'Báo cáo (1).pdf');
      expect(localPathFor(url)).toBe(
        join(
          uploadRoot(),
          'task-management',
          'tasks',
          '7',
          'attachments',
          'Báo cáo (1).pdf',
        ),
      );
    });

    it('returns null for external URLs and path traversal', () => {
      expect(localPathFor('https://cdn.example.com/a.png')).toBeNull();
      expect(localPathFor('/uploads/..%2F..%2Fetc/passwd')).toBeNull();
      expect(localPathFor('/uploads/../../etc/passwd')).toBeNull();
      expect(localPathFor('/uploads/%E0%A4%A')).toBeNull(); // malformed escape
      expect(resolve(uploadRoot())).toBe(uploadRoot());
    });
  });
});
