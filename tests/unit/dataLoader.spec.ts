/**
 * Unit tests: type-safe JSON data loaders.
 */
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ScriptError, ScriptErrorCode } from '@core/errors';
import {
  isPlainObject,
  loadEnvData,
  loadJsonData,
  parseJsonWithGuard,
  type DataValidator,
} from '@utils/index';

interface Product {
  readonly sku: string;
  readonly price: number;
}

const isProduct = (value: unknown): value is Product =>
  isPlainObject(value) && typeof value.sku === 'string' && typeof value.price === 'number';

/** Captures the thrown error of a synchronous call. */
function catchError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('Expected function to throw.');
}

let tempDir: string;

test.beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-data-'));
});

test.afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function writeJson(fileName: string, content: unknown): string {
  const filePath = path.join(tempDir, fileName);
  fs.writeFileSync(filePath, typeof content === 'string' ? content : JSON.stringify(content));
  return filePath;
}

test.describe('parseJsonWithGuard()', { tag: '@unit' }, () => {
  test('parses JSON and narrows the type with a type guard', () => {
    const product = parseJsonWithGuard('{"sku":"A1","price":9.5}', isProduct);
    expect(product.price).toBe(9.5);
  });

  test('invalid JSON -> ScriptError INVALID_TEST_DATA', () => {
    const error = catchError(() => parseJsonWithGuard('{ not json', isProduct));

    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).code).toBe(ScriptErrorCode.INVALID_TEST_DATA);
  });

  test('guard rejection -> ScriptError DATA_VALIDATION_FAILED', () => {
    const error = catchError(() => parseJsonWithGuard('{"sku":"A1"}', isProduct));

    expect((error as ScriptError).code).toBe(ScriptErrorCode.DATA_VALIDATION_FAILED);
  });

  test('result-style validators can transform data', () => {
    const toUpperSku: DataValidator<Product> = (value) =>
      isProduct(value)
        ? { valid: true, data: { ...value, sku: value.sku.toUpperCase() } }
        : { valid: false, errors: ['not a product'] };

    expect(parseJsonWithGuard('{"sku":"a1","price":1}', toUpperSku).sku).toBe('A1');
  });
});

test.describe('loadJsonData()', { tag: '@unit' }, () => {
  test('loads and validates a file', () => {
    const filePath = writeJson('product.json', { sku: 'B2', price: 3 });
    expect(loadJsonData(filePath, isProduct)).toEqual({ sku: 'B2', price: 3 });
  });

  test('missing file -> ScriptError DATA_FILE_NOT_FOUND', () => {
    const error = catchError(() => loadJsonData(path.join(tempDir, 'missing.json')));

    expect(error).toBeInstanceOf(ScriptError);
    expect((error as ScriptError).code).toBe(ScriptErrorCode.DATA_FILE_NOT_FOUND);
  });
});

test.describe('loadEnvData()', { tag: '@unit' }, () => {
  test('prefers the environment-specific file', () => {
    writeJson('catalog.json', { sku: 'DEFAULT', price: 1 });
    writeJson('catalog.qa.json', { sku: 'QA', price: 2 });

    const data = loadEnvData('catalog', { env: 'qa', dataDir: tempDir, validator: isProduct });

    expect(data.sku).toBe('QA');
  });

  test('falls back to the default file when no env file exists', () => {
    writeJson('catalog.json', { sku: 'DEFAULT', price: 1 });

    const data = loadEnvData('catalog', { env: 'staging', dataDir: tempDir, validator: isProduct });

    expect(data.sku).toBe('DEFAULT');
  });

  test('does not silently fall back when the env file is invalid', () => {
    writeJson('catalog.json', { sku: 'DEFAULT', price: 1 });
    writeJson('catalog.qa.json', '{ broken');

    const error = catchError(() =>
      loadEnvData('catalog', { env: 'qa', dataDir: tempDir, validator: isProduct })
    );

    expect((error as ScriptError).code).toBe(ScriptErrorCode.INVALID_TEST_DATA);
  });

  test('blank base name -> ScriptError INVALID_TEST_DATA', () => {
    const error = catchError(() => loadEnvData('   ', { env: 'local', dataDir: tempDir }));
    expect((error as ScriptError).code).toBe(ScriptErrorCode.INVALID_TEST_DATA);
  });
});
