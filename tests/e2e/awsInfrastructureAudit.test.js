const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');

function readRepoFile(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractYamlResourceBlock(yamlText, logicalId) {
  const lines = yamlText.split(/\r?\n/);
  const startIdx = lines.findIndex((l) => l === `  ${logicalId}:`);
  if (startIdx === -1) return '';
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (/^  [A-Za-z0-9]+:\s*$/.test(lines[i]) || /^[A-Za-z0-9]+:\s*$/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  return lines.slice(startIdx, endIdx).join('\n');
}

describe('AWS CloudFormation, Nginx Security Headers & CD Drift Prevention Audit', () => {
  test('02-ecs-services.yaml cấp đủ URL nội bộ ECS Service Connect cho cả 5 microservices và đặt ENABLE_DELIVERY_SIMULATION=false', () => {
    const ecsYaml = readRepoFile('aws/02-ecs-services.yaml');

    const authTd = extractYamlResourceBlock(ecsYaml, 'AuthTaskDefinition');
    expect(authTd).toContain('Name: RESTAURANT_SERVICE_URL');
    expect(authTd).toContain('Value: http://restaurant-service:3001');
    expect(authTd).toContain('Name: ORDER_SERVICE_URL');
    expect(authTd).toContain('Value: http://order-service:3002');

    const restTd = extractYamlResourceBlock(ecsYaml, 'RestaurantTaskDefinition');
    expect(restTd).toContain('Name: AUTH_SERVICE_URL');
    expect(restTd).toContain('Name: ORDER_SERVICE_URL');
    expect(restTd).toContain('Name: GEMINI_API_KEY');

    const orderTd = extractYamlResourceBlock(ecsYaml, 'OrderTaskDefinition');
    expect(orderTd).toContain('Name: AUTH_SERVICE_URL');
    expect(orderTd).toContain('Name: RESTAURANT_SERVICE_URL');

    const payTd = extractYamlResourceBlock(ecsYaml, 'PaymentTaskDefinition');
    expect(payTd).toContain('Name: AUTH_SERVICE_URL');
    expect(payTd).toContain('Name: RESTAURANT_SERVICE_URL');
    expect(payTd).toContain('Name: ORDER_SERVICE_URL');

    const delivTd = extractYamlResourceBlock(ecsYaml, 'DeliveryTaskDefinition');
    expect(delivTd).toContain('Name: AUTH_SERVICE_URL');
    expect(delivTd).toContain('Name: RESTAURANT_SERVICE_URL');
    expect(delivTd).toContain('Name: ORDER_SERVICE_URL');
    expect(delivTd).toMatch(/Name:\s*ENABLE_DELIVERY_SIMULATION[\s\S]*?Value:\s*'false'/);
  });

  test('01-foundation.yaml chuyển hướng toàn bộ HTTP /api/v1/* sang HTTPS khi bật SSL và bật stickiness cho FrontendTargetGroup', () => {
    const foundationYaml = readRepoFile('aws/01-foundation.yaml');

    expect(foundationYaml).toContain('HasNoHttps:');
    for (const ruleName of [
      'AuthListenerRule',
      'RestaurantListenerRulePrimary',
      'RestaurantListenerRuleSecondary',
      'OrderListenerRule',
      'PaymentListenerRule',
      'DeliveryListenerRule',
    ]) {
      const ruleBlock = extractYamlResourceBlock(foundationYaml, ruleName);
      expect(ruleBlock).toContain('Condition: HasNoHttps');
    }

    const feTg = extractYamlResourceBlock(foundationYaml, 'FrontendTargetGroup');
    expect(feTg).toContain('Key: stickiness.enabled');
    expect(feTg).toContain("Value: 'true'");

    // Không TargetGroup nào được có trùng lặp Key trong TargetGroupAttributes
    for (const tg of [
      'FrontendTargetGroup',
      'AuthTargetGroup',
      'RestaurantTargetGroup',
      'OrderTargetGroup',
      'PaymentTargetGroup',
      'DeliveryTargetGroup',
    ]) {
      const block = extractYamlResourceBlock(foundationYaml, tg);
      const keys = [...block.matchAll(/- Key:\s*(\S+)/g)].map((m) => m[1]);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  test('frontend/nginx.aws.conf trả đầy đủ security headers chuẩn bảo mật và bật cache ảnh/font tĩnh tránh no-store làm nháy đen sổ tay 3D', () => {
    const nginxConf = readRepoFile('frontend/nginx.aws.conf');
    expect(nginxConf).toContain('X-Content-Type-Options "nosniff"');
    expect(nginxConf).toContain('X-Frame-Options "SAMEORIGIN"');
    expect(nginxConf).toContain('Referrer-Policy "strict-origin-when-cross-origin"');
    expect(nginxConf).toContain('Permissions-Policy "camera=(), microphone=()"');
    expect(nginxConf).toContain('location ^~ /assets/');
    expect(nginxConf).toMatch(/location\s+~\*\s+\\\.\(\?:webp\|png/);
    expect(nginxConf).toContain('Cache-Control "public, max-age=604800, stale-while-revalidate=86400"');

    const sketchbookHtml = readRepoFile('frontend/public/landing-pages/meng-to-sketchbook.html');
    expect(sketchbookHtml).toContain('loadPageIntoRam');
    const webpPages = [
      'tphcm-banh-mi.webp',
      'hanoi-bun-thang.webp',
      'danang-mi-quang.webp',
      'haiphong-banh-da-cua.webp',
      'cantho-banh-tet.webp',
      'hue-bun-bo-hue.webp',
      'bacninh-banh-phu-the.webp',
      'quangninh-cha-muc.webp',
      'dongnai-goi-buoi.webp',
    ];
    for (const file of webpPages) {
      expect(sketchbookHtml).toContain(file);
      expect(
        fs.existsSync(path.join(ROOT, 'frontend/public/landing-pages/meng-to-sketchbook', file))
      ).toBe(true);
    }
  });

  test('.github/workflows/deploy-aws.yml đồng bộ trực tiếp Environment/Secrets từ aws/02-ecs-services.yaml để chống drift cấu hình ECS và truyền optional VITE_FIREBASE_*', () => {
    const workflow = readRepoFile('.github/workflows/deploy-aws.yml');
    expect(workflow).toContain('aws/02-ecs-services.yaml');
    expect(workflow).toContain('aws cloudformation describe-stacks');
    expect(workflow).toContain('td["containerDefinitions"][0]["environment"]');
    expect(workflow).toContain('td["containerDefinitions"][0]["secrets"]');
    expect(workflow).toContain('VITE_FIREBASE_API_KEY');
    expect(workflow).toContain('--build-arg');
  });

  test('Cả 5 backend microservices không còn fallback production cứng tới *.onrender.com mà dùng DNS nội bộ ECS/Docker', () => {
    const services = ['auth-service', 'restaurant-service', 'order-service', 'payment-service', 'delivery-service'];
    const walk = (dir) => {
      let files = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') files = files.concat(walk(full));
        } else if (entry.name.endsWith('.js')) {
          files.push(full);
        }
      }
      return files;
    };

    const hits = [];
    for (const svc of services) {
      const srcDir = path.join(ROOT, 'services', svc, 'src');
      for (const file of walk(srcDir)) {
        const content = fs.readFileSync(file, 'utf8');
        if (/onrender\.com/i.test(content)) {
          hits.push(path.relative(ROOT, file));
        }
      }
    }
    expect(hits).toEqual([]);
  });
});
