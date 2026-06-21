/* Suika Game · 西瓜游戏
 * Phaser 3 + Matter.js 实现
 * 仿 playsuikagame.com 网页版
 */

const CONFIG = {
  W: 420,
  H: 600,
  WALL: 14,            // 墙体厚度
  DROP_Y: 80,          // 投放预览的 y 坐标
  DANGER_Y: 130,       // 游戏结束判定线 y 坐标
  DANGER_GRACE_MS: 1500, // 水果越过判定线后给多久才算游戏结束
  DROP_COOLDOWN_MS: 420,
  GRAVITY_Y: 1.0,
};

// 11 种水果：从樱桃到西瓜
const FRUITS = [
  { name: 'cherry',     zh: '樱桃',   color: 0xe8403a, dark: 0xa41a16, r: 16 },
  { name: 'strawberry', zh: '草莓',   color: 0xf25c7a, dark: 0xb32d4a, r: 22 },
  { name: 'grape',      zh: '葡萄',   color: 0x9b59d6, dark: 0x5e2c8a, r: 30 },
  { name: 'dekopon',    zh: '丑橘',   color: 0xf5a623, dark: 0xb47010, r: 38 },
  { name: 'persimmon',  zh: '柿子',   color: 0xff7a3c, dark: 0xc04510, r: 48 },
  { name: 'apple',      zh: '苹果',   color: 0xe8453c, dark: 0x9a1e18, r: 60 },
  { name: 'pear',       zh: '梨',     color: 0xd7e36b, dark: 0x86913a, r: 74 },
  { name: 'peach',      zh: '桃子',   color: 0xffb3ba, dark: 0xd67a85, r: 88 },
  { name: 'pineapple',  zh: '菠萝',   color: 0xf3d34a, dark: 0xa68810, r: 104 },
  { name: 'melon',      zh: '哈密瓜', color: 0xa7d96a, dark: 0x5e8c2a, r: 122 },
  { name: 'watermelon', zh: '西瓜',   color: 0x36a85a, dark: 0x1d5f30, r: 144 },
];

// 仅前 5 种可作为投放水果
const SPAWNABLE = [0, 1, 2, 3, 4];

class GameScene extends Phaser.Scene {
  constructor() {
    super({ key: 'GameScene' });
  }

  create() {
    this.score = 0;
    this.best = Number(localStorage.getItem('suika_best') || 0);
    this.gameOver = false;
    this.canDrop = true;
    this.dropCooldownTimer = null;
    this.dangerTimers = new Map(); // body.id -> ms timestamp when first crossed line
    this.pendingMerges = new Set(); // 防止同一对 body 重复入队
    this.mergeQueue = [];           // 碰撞事件只入队，afterupdate 时统一处理

    this.drawBackground();
    this.createTextures();
    this.createWalls();
    this.createUi();

    // 物理全局参数（左右下三面墙已手动建立，顶部开放供投放）
    this.matter.world.setGravity(0, CONFIG.GRAVITY_Y);
    this.matter.world.engine.world.gravity.scale = 0.0014;

    // 初始化投放水果
    this.currentTier = this.randomTier();
    this.nextTier = this.randomTier();
    this.spawnDropper();

    // 输入
    this.input.on('pointermove', this.onPointerMove, this);
    this.input.on('pointerdown', this.onPointerDown, this);

    // 碰撞（Phaser 3 中 Matter 碰撞事件挂在 world 上）
    this.matter.world.on('collisionstart', this.onCollisionStart, this);
    // 在物理 step 之间处理合并队列（同步 destroy/create 会让 Matter 拿到悬空 body）
    this.matter.world.on('afterupdate', this.processMergeQueue, this);

    // 游戏结束判定
    this.time.addEvent({
      delay: 250,
      callback: this.checkGameOver,
      callbackScope: this,
      loop: true,
    });

    // 更新右侧 UI
    this.updateBest();
    this.renderEvolutionChain();
  }

  // 渲染水果进化路径（DOM 侧）
  renderEvolutionChain() {
    const container = document.getElementById('evolution-chain');
    if (!container) return;
    container.innerHTML = '';

    const MAX = 38; // 单个水果最大边长 px
    FRUITS.forEach((fruit, i) => {
      const key = `fruit-${i}`;
      if (!this.textures.exists(key)) return;

      const item = document.createElement('div');
      item.className = 'evolution__item';

      const canvas = document.createElement('canvas');
      const src = this.textures.get(key).getSourceImage();
      // 按最大水果归一化：保证小水果也可见、大水果不溢出
      const scale = MAX / src.width;
      canvas.width = src.width * scale;
      canvas.height = src.height * scale;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
      item.appendChild(canvas);

      const name = document.createElement('div');
      name.className = 'evolution__name';
      name.textContent = fruit.zh;
      item.appendChild(name);

      container.appendChild(item);

      // 不是最后一个就加箭头
      if (i < FRUITS.length - 1) {
        const arrow = document.createElement('div');
        arrow.className = 'evolution__arrow';
        arrow.textContent = '→';
        container.appendChild(arrow);
      }
    });
  }

  /* ---------- 背景 ---------- */
  drawBackground() {
    const g = this.add.graphics();
    // 容器内壁背景渐变
    g.fillGradientStyle(0xfef2d4, 0xfef2d4, 0xfcd9a0, 0xfcc070, 1);
    g.fillRect(0, 0, CONFIG.W, CONFIG.H);

    // 危险线（虚线）
    const lineG = this.add.graphics();
    lineG.lineStyle(2, 0xff6b6b, 0.9);
    const dashLen = 10, gap = 8;
    for (let x = CONFIG.WALL; x < CONFIG.W - CONFIG.WALL; x += dashLen + gap) {
      lineG.beginPath();
      lineG.moveTo(x, CONFIG.DANGER_Y);
      lineG.lineTo(Math.min(x + dashLen, CONFIG.W - CONFIG.WALL), CONFIG.DANGER_Y);
      lineG.strokePath();
    }
  }

  /* ---------- 纹理生成 ---------- */
  createTextures() {
    if (this.textures.exists('fruit-0')) return;

    FRUITS.forEach((fruit, i) => {
      const r = fruit.r;
      const size = r * 2 + 8;
      const cx = size / 2;
      const cy = size / 2;
      const g = this.make.graphics({ x: 0, y: 0, add: false });

      // 外圈描边（深色）
      g.fillStyle(fruit.dark, 1);
      g.fillCircle(cx, cy, r);

      // 主体
      g.fillStyle(fruit.color, 1);
      g.fillCircle(cx, cy, r - 2.5);

      // 高光（左上）
      g.fillStyle(0xffffff, 0.35);
      g.fillCircle(cx - r * 0.35, cy - r * 0.4, r * 0.32);
      g.fillStyle(0xffffff, 0.6);
      g.fillCircle(cx - r * 0.4, cy - r * 0.45, r * 0.14);

      // 西瓜特有：黑色条纹
      if (fruit.name === 'watermelon') {
        g.lineStyle(3, 0x1d5f30, 1);
        for (let a = 0; a < Math.PI * 2; a += Math.PI / 5) {
          g.beginPath();
          g.moveTo(cx + Math.cos(a) * r * 0.3, cy + Math.sin(a) * r * 0.3);
          g.lineTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
          g.strokePath();
        }
      }

      // 哈密瓜 / 菠萝纹理
      if (fruit.name === 'melon' || fruit.name === 'pineapple') {
        g.lineStyle(1.5, fruit.dark, 0.5);
        for (let yy = -r; yy < r; yy += 8) {
          g.beginPath();
          g.moveTo(cx - r * 0.8, cy + yy);
          g.lineTo(cx + r * 0.8, cy + yy);
          g.strokePath();
        }
      }

      // 顶部小叶子（除了最小的几个）
      if (i >= 2) {
        g.fillStyle(0x5fae3a, 1);
        g.beginPath();
        g.moveTo(cx, cy - r + 2);
        g.lineTo(cx - r * 0.22, cy - r - r * 0.18);
        g.lineTo(cx + r * 0.22, cy - r - r * 0.18);
        g.closePath();
        g.fillPath();
        g.fillStyle(0x4a8a2a, 1);
        g.fillRect(cx - 1.2, cy - r - r * 0.05, 2.4, r * 0.2);
      }

      // 可爱小脸：两只眼睛 + 嘴
      if (i >= 1) {
        const eyeY = cy + r * 0.05;
        const eyeX = r * 0.32;
        const eyeR = Math.max(2, r * 0.08);
        // 眼白
        g.fillStyle(0x3a2a1a, 1);
        g.fillCircle(cx - eyeX, eyeY, eyeR);
        g.fillCircle(cx + eyeX, eyeY, eyeR);
        // 高光小白点
        g.fillStyle(0xffffff, 0.95);
        g.fillCircle(cx - eyeX + eyeR * 0.3, eyeY - eyeR * 0.3, eyeR * 0.4);
        g.fillCircle(cx + eyeX + eyeR * 0.3, eyeY - eyeR * 0.3, eyeR * 0.4);

        // 嘴
        g.lineStyle(1.6, 0x3a2a1a, 0.9);
        g.beginPath();
        g.arc(cx, cy + r * 0.25, r * 0.18, 0.15 * Math.PI, 0.85 * Math.PI);
        g.strokePath();
        // 腮红
        g.fillStyle(0xff8a8a, 0.35);
        g.fillCircle(cx - r * 0.5, cy + r * 0.2, r * 0.12);
        g.fillCircle(cx + r * 0.5, cy + r * 0.2, r * 0.12);
      }

      g.generateTexture(`fruit-${i}`, size, size);
      g.destroy();
    });
  }

  /* ---------- 物理墙 ---------- */
  createWalls() {
    const w = CONFIG.WALL;
    const opts = { isStatic: true, friction: 0.4, restitution: 0.05 };
    // 左、右、底
    this.matter.add.rectangle(w / 2, CONFIG.H / 2, w, CONFIG.H, opts);
    this.matter.add.rectangle(CONFIG.W - w / 2, CONFIG.H / 2, w, CONFIG.H, opts);
    this.matter.add.rectangle(CONFIG.W / 2, CONFIG.H - w / 2, CONFIG.W, w, opts);

    // 墙体视觉（木色）
    const draw = this.add.graphics();
    draw.fillStyle(0xc98a4a, 1);
    draw.fillRect(0, 0, w, CONFIG.H);
    draw.fillRect(CONFIG.W - w, 0, w, CONFIG.H);
    draw.fillRect(0, CONFIG.H - w, CONFIG.W, w);
    // 木纹深色边
    draw.fillStyle(0x8a5a2a, 1);
    draw.fillRect(w - 3, 0, 3, CONFIG.H);
    draw.fillRect(CONFIG.W - w, 0, 3, CONFIG.H);
    draw.fillRect(0, CONFIG.H - w, CONFIG.W, 3);
  }

  /* ---------- UI（DOM 侧） ---------- */
  createUi() {
    this.scoreEl = document.getElementById('score');
    this.bestEl = document.getElementById('best');
    this.nextPreviewEl = document.getElementById('next-preview');
    this.setScore(0);
    this.renderNextPreview();
  }

  setScore(s) {
    this.score = s;
    if (this.scoreEl) this.scoreEl.textContent = s;
  }

  updateBest() {
    if (this.bestEl) this.bestEl.textContent = this.best;
  }

  renderNextPreview() {
    if (!this.nextPreviewEl) return;
    this.nextPreviewEl.innerHTML = '';
    const scene = this;
    const key = `fruit-${this.nextTier}`;
    if (!this.textures.exists(key)) return;
    const src = this.textures.get(key).getSourceImage();
    const canvas = document.createElement('canvas');
    const max = 70;
    const scale = Math.min(1, max / src.width);
    canvas.width = src.width * scale;
    canvas.height = src.height * scale;
    canvas.style.imageRendering = 'auto';
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    this.nextPreviewEl.appendChild(canvas);
  }

  /* ---------- 投放 ---------- */
  randomTier() {
    // 加权：越小概率越高
    const weights = [5, 4, 3, 2, 1];
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < SPAWNABLE.length; i++) {
      r -= weights[i];
      if (r <= 0) return SPAWNABLE[i];
    }
    return 0;
  }

  spawnDropper() {
    const r = FRUITS[this.currentTier].r;
    const x = Phaser.Math.Clamp(
      this.input.activePointer.x,
      CONFIG.WALL + r + 2,
      CONFIG.W - CONFIG.WALL - r - 2
    );
    // 默认 x（首次未移动鼠标）
    const startX = (this.input.activePointer.x === 0)
      ? CONFIG.W / 2
      : x;
    this.dropper = this.add.image(startX, CONFIG.DROP_Y, `fruit-${this.currentTier}`);
    this.dropper.setAlpha(0.92);
    // 轻微浮动
    this.tweens.add({
      targets: this.dropper,
      y: CONFIG.DROP_Y - 4,
      duration: 700,
      yoyo: true,
      repeat: -1,
      ease: 'Sine.inOut',
    });
  }

  onPointerMove(pointer) {
    if (this.gameOver || !this.dropper) return;
    const r = FRUITS[this.currentTier].r;
    const x = Phaser.Math.Clamp(
      pointer.x,
      CONFIG.WALL + r + 2,
      CONFIG.W - CONFIG.WALL - r - 2
    );
    this.dropper.x = x;
  }

  onPointerDown() {
    if (this.gameOver || !this.canDrop || !this.dropper) return;
    this.dropCurrent();
  }

  dropCurrent() {
    this.canDrop = false;
    const tier = this.currentTier;
    const x = this.dropper.x;
    const r = FRUITS[tier].r;

    // 移除预览
    this.dropper.destroy();
    this.dropper = null;

    // 创建物理水果
    const fruit = this.matter.add.image(x, CONFIG.DROP_Y, `fruit-${tier}`, null, {
      shape: { type: 'circle', radius: r },
      friction: 0.4,
      restitution: 0.12,
      frictionStatic: 0.5,
      density: 0.0012 + tier * 0.0002,
    });
    fruit.body.fruitTier = tier;
    fruit.body.label = `fruit-${tier}`;
    // 防止穿透：设置速度上限
    fruit.body.slop = 0.02;

    // 投放音效（Web Audio 简易合成）
    this.playPop(220, 0.06);

    // 切换 currentTier <- nextTier，生成新的 nextTier
    this.currentTier = this.nextTier;
    this.nextTier = this.randomTier();
    this.renderNextPreview();

    // 冷却后生成新 dropper
    this.dropCooldownTimer = this.time.delayedCall(CONFIG.DROP_COOLDOWN_MS, () => {
      this.canDrop = true;
      if (!this.gameOver) this.spawnDropper();
    });
  }

  /* ---------- 碰撞合并（队列化，避免 Matter step 拿到悬空 body） ---------- */
  onCollisionStart(event) {
    if (this.gameOver) return;
    for (const pair of event.pairs) {
      const a = pair.bodyA;
      const b = pair.bodyB;
      if (!a || !b) continue;
      // 跳过墙
      if (a.isStatic || b.isStatic) continue;
      const ta = a.fruitTier;
      const tb = b.fruitTier;
      if (ta == null || tb == null) continue;
      if (ta !== tb) continue;
      const key = `${Math.min(a.id, b.id)}-${Math.max(a.id, b.id)}`;
      if (this.pendingMerges.has(key)) continue;
      this.pendingMerges.add(key);
      this.mergeQueue.push({ aId: a.id, bId: b.id, tier: ta, key });
    }
  }

  // 在 afterupdate（物理 step 之间）批量处理：先全部销毁，再全部创建
  processMergeQueue() {
    if (this.gameOver || !this.mergeQueue || this.mergeQueue.length === 0) return;

    try {
      const MatterLib = Phaser.Physics.Matter.Matter;
      const allBodies = MatterLib.Composite.allBodies(this.matter.world.engine.world);
      const bodyMap = new Map();
      for (const b of allBodies) {
        if (b) bodyMap.set(b.id, b);
      }

      const queue = this.mergeQueue.splice(0);
      console.log(`[mergeQueue] start: ${queue.length} pairs queued, world has ${allBodies.length} bodies`);
      const handled = new Set();
      const ops = [];

      // 1. 筛出本帧真正有效的合并对（去重 + body 仍存在 + gameObject 仍 active + tier 未变）
      for (const item of queue) {
        if (handled.has(item.aId) || handled.has(item.bId)) {
          console.log(`[mergeQueue] skip handled: a=${item.aId} b=${item.bId} tier=${item.tier}`);
          continue;
        }
        const a = bodyMap.get(item.aId);
        const b = bodyMap.get(item.bId);
        if (!a || !b) {
          console.warn(`[mergeQueue] body missing in world: a=${item.aId}(${!!a}) b=${item.bId}(${!!b})`);
          continue;
        }
        if (!a.gameObject || a.gameObject.active === false) {
          console.warn(`[mergeQueue] a.gameObject dead:`, this.describeBody(a));
          continue;
        }
        if (!b.gameObject || b.gameObject.active === false) {
          console.warn(`[mergeQueue] b.gameObject dead:`, this.describeBody(b));
          continue;
        }
        if (a.fruitTier !== item.tier || b.fruitTier !== item.tier) {
          console.warn(`[mergeQueue] tier mismatch: a.tier=${a.fruitTier} b.tier=${b.fruitTier} expected=${item.tier}`);
          continue;
        }
        ops.push({ a, b, tier: item.tier });
        handled.add(item.aId);
        handled.add(item.bId);
      }

      if (ops.length === 0) return;

      // 2. 先计算落点 & 销毁所有老 body（让 Matter 在下一步前清掉悬空引用）
      const spawns = [];
      for (const op of ops) {
        const imgA = op.a.gameObject;
        const imgB = op.b.gameObject;
        const mx = (imgA.x + imgB.x) / 2;
        const my = (imgA.y + imgB.y) / 2;
        console.log(`[merge] destroy tier=${op.tier} a=${op.a.id}@(${imgA.x.toFixed(0)},${imgA.y.toFixed(0)}) b=${op.b.id}@(${imgB.x.toFixed(0)},${imgB.y.toFixed(0)})`);
        // 关键：销毁前先杀掉所有 tween，否则 scale tween 会在 body=null 后继续跑
        // 触发 Matter.Body.scale(null) → undefined.position 崩溃
        this.tweens.killTweensOf(imgA);
        this.tweens.killTweensOf(imgB);
        this.dangerTimers.delete(op.a.id);
        this.dangerTimers.delete(op.b.id);
        imgA.destroy();
        imgB.destroy();
        this.playPop(440 + op.tier * 40, 0.08);

        if (op.tier >= FRUITS.length - 1) {
          this.setScore(this.score + 200);
          this.flashAt(mx, my, 0xffffff);
        } else {
          spawns.push({ x: mx, y: my, tier: op.tier + 1 });
        }
      }

      // 3. 再统一创建新水果（同一个物理 step 里：先减后加，Pair 表干净）
      for (const s of spawns) {
        this.spawnMergedFruit(s.x, s.y, s.tier);
      }
    } catch (e) {
      console.error('[mergeQueue] crashed:', e, e && e.stack);
    }
  }

  spawnMergedFruit(x, y, tier) {
    try {
      const r = FRUITS[tier].r;
      const nf = this.matter.add.image(x, y, `fruit-${tier}`, null, {
        shape: { type: 'circle', radius: r },
        friction: 0.4,
        restitution: 0.12,
        frictionStatic: 0.5,
        density: 0.0012 + tier * 0.0002,
      });
      nf.body.fruitTier = tier;
      nf.body.label = `fruit-${tier}`;
      nf.setScale(0.4);
      // scale tween 会触发 Matter.Body.scale 同步，destroy 前必须 kill；
      // onUpdate 里再加一道：body 没了就主动停止
      this.tweens.add({
        targets: nf,
        scale: 1,
        duration: 160,
        ease: 'Back.out',
        onUpdate: (tween) => {
          if (!nf.body || !nf.active) tween.stop();
        },
      });
      this.flashAt(x, y, FRUITS[tier].color);
      this.setScore(this.score + (tier + 1));
      console.log(`[spawn] tier=${tier} id=${nf.body.id} at (${x.toFixed(0)},${y.toFixed(0)})`);
      if (tier === FRUITS.length - 1) this.playPop(880, 0.18);
    } catch (e) {
      console.error('[spawnMergedFruit] crashed:', e, e && e.stack);
    }
  }

  describeBody(body) {
    if (!body) return 'null';
    const go = body.gameObject;
    return {
      id: body.id,
      label: body.label,
      fruitTier: body.fruitTier,
      isStatic: body.isStatic,
      hasPosition: !!body.position,
      pos: body.position ? { x: body.position.x.toFixed(1), y: body.position.y.toFixed(1) } : null,
      hasGameObject: !!go,
      goActive: go ? go.active : null,
      goType: go ? go.type : null,
    };
  }

  flashAt(x, y, color) {
    const r = 40;
    const flash = this.add.graphics();
    flash.fillStyle(color, 0.7);
    flash.fillCircle(x, y, r);
    flash.setDepth(10);
    this.tweens.add({
      targets: flash,
      alpha: 0,
      scale: 1.8,
      duration: 220,
      ease: 'Cubic.out',
      onComplete: () => flash.destroy(),
    });
  }

  /* ---------- 游戏结束判定 ---------- */
  checkGameOver() {
    if (this.gameOver) return;
    const MatterLib = Phaser.Physics.Matter.Matter;
    let bodies;
    try {
      bodies = MatterLib.Composite.allBodies(this.matter.world.engine.world);
    } catch (e) {
      console.warn('[checkGameOver] allBodies failed:', e);
      return;
    }
    const now = this.time.now;
    let anyInDanger = false;

    for (let i = 0; i < bodies.length; i++) {
      const body = bodies[i];
      try {
        if (!body) {
          console.warn(`[checkGameOver] bodies[${i}] is nullish; len=${bodies.length}`);
          continue;
        }
        if (body.isStatic) continue;
        if (body.fruitTier == null) continue;
        if (!body.position) {
          console.warn('[checkGameOver] body without position:', this.describeBody(body));
          continue;
        }
        // 用 body 顶端 y
        const topY = body.position.y - FRUITS[body.fruitTier].r;
        // 是否还在下落中（速度大）？如果还在高速运动，不算卡住
        const v = body.velocity || { x: 0, y: 0 };
        const speed = Math.hypot(v.x, v.y);
        if (topY < CONFIG.DANGER_Y && speed < 1.2) {
          anyInDanger = true;
          if (!this.dangerTimers.has(body.id)) {
            this.dangerTimers.set(body.id, now);
          }
        } else {
          this.dangerTimers.delete(body.id);
        }
      } catch (e) {
        console.error('[checkGameOver] body iter crashed:', e, 'body=', this.describeBody(body));
      }
    }

    // 如果有任意一个超过宽限期
    for (const [, t] of this.dangerTimers) {
      if (now - t > CONFIG.DANGER_GRACE_MS) {
        this.endGame();
        return;
      }
    }

    // 危险闪烁提示
    if (anyInDanger) {
      this.flashDangerLine();
    }
  }

  flashDangerLine() {
    if (this._dangerFlashing) return;
    this._dangerFlashing = true;
    const g = this.add.graphics();
    g.fillStyle(0xff5050, 0.18);
    g.fillRect(CONFIG.WALL, CONFIG.DANGER_Y - 50, CONFIG.W - CONFIG.WALL * 2, 50);
    g.setDepth(8);
    this.tweens.add({
      targets: g,
      alpha: 0,
      duration: 500,
      onComplete: () => {
        g.destroy();
        this._dangerFlashing = false;
      },
    });
  }

  endGame() {
    this.gameOver = true;
    if (this.dropCooldownTimer) this.dropCooldownTimer.remove();
    if (this.dropper) { this.dropper.destroy(); this.dropper = null; }

    // 更新最佳
    if (this.score > this.best) {
      this.best = this.score;
      localStorage.setItem('suika_best', String(this.best));
      this.updateBest();
    }

    this.showGameOverPanel();
  }

  showGameOverPanel() {
    const overlay = this.add.graphics();
    overlay.fillStyle(0x000000, 0.55);
    overlay.fillRect(0, 0, CONFIG.W, CONFIG.H);
    overlay.setDepth(50);

    const panelW = 280, panelH = 200;
    const px = (CONFIG.W - panelW) / 2;
    const py = (CONFIG.H - panelH) / 2;
    const panel = this.add.graphics();
    panel.fillStyle(0xfffaf0, 1);
    panel.fillRoundedRect(px, py, panelW, panelH, 18);
    panel.lineStyle(3, 0xe8c89a, 1);
    panel.strokeRoundedRect(px, py, panelW, panelH, 18);
    panel.setDepth(51);

    const title = this.add.text(CONFIG.W / 2, py + 36, '游戏结束', {
      fontFamily: 'Baloo 2, system-ui, sans-serif',
      fontSize: '28px',
      color: '#8a5a2a',
      fontStyle: '700',
    }).setOrigin(0.5).setDepth(52);

    const scoreText = this.add.text(CONFIG.W / 2, py + 82, `得分：${this.score}`, {
      fontFamily: 'Nunito, system-ui, sans-serif',
      fontSize: '22px',
      color: '#3a2a1a',
      fontStyle: '700',
    }).setOrigin(0.5).setDepth(52);

    const bestText = this.add.text(CONFIG.W / 2, py + 112, `最佳：${this.best}`, {
      fontFamily: 'Nunito, system-ui, sans-serif',
      fontSize: '16px',
      color: '#8a6a4a',
    }).setOrigin(0.5).setDepth(52);

    // 按钮
    const btnW = 160, btnH = 44;
    const btn = this.add.rectangle(CONFIG.W / 2, py + 162, btnW, btnH, 0xff7a59)
      .setDepth(52);
    const btnLabel = this.add.text(CONFIG.W / 2, py + 162, '再玩一次', {
      fontFamily: 'Baloo 2, system-ui, sans-serif',
      fontSize: '18px',
      color: '#ffffff',
      fontStyle: '700',
    }).setOrigin(0.5).setDepth(53);

    btn.setInteractive({ useHandCursor: true });
    btn.on('pointerover', () => btn.setFillStyle(0xff5c3a));
    btn.on('pointerout', () => btn.setFillStyle(0xff7a59));
    btn.on('pointerdown', () => {
      this.scene.restart();
    });

    this.children.bringToTop(title);
    this.children.bringToTop(scoreText);
    this.children.bringToTop(bestText);
    this.children.bringToTop(btn);
    this.children.bringToTop(btnLabel);
  }

  /* ---------- 音效 ---------- */
  playPop(freq, dur) {
    try {
      if (!this._audioCtx) {
        this._audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      }
      const ctx = this._audioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.5, ctx.currentTime + dur);
      gain.gain.setValueAtTime(0.0001, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + dur);
    } catch (e) {
      // 忽略音频错误
    }
  }
}

/* ---------- 启动 ---------- */
window.addEventListener('load', () => {
  // 全局错误捕获：把 Phaser 内部崩溃的 stack 也打出来
  window.addEventListener('error', (e) => {
    console.error('[GLOBAL ERROR]', e.message);
    if (e.error && e.error.stack) console.error(e.error.stack);
    else if (e.filename) console.error(`  at ${e.filename}:${e.lineno}:${e.colno}`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    console.error('[UNHANDLED REJECTION]', e.reason);
    if (e.reason && e.reason.stack) console.error(e.reason.stack);
  });

  const config = {
    type: Phaser.AUTO,
    parent: 'game-container',
    width: CONFIG.W,
    height: CONFIG.H,
    backgroundColor: '#fef7e8',
    physics: {
      default: 'matter',
      matter: {
        gravity: { y: CONFIG.GRAVITY_Y, scale: 0.0014 },
        debug: false,
        enableSleeping: false,
      },
    },
    scene: [GameScene],
    scale: {
      mode: Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
    },
    render: {
      antialias: true,
      roundPixels: true,
    },
  };
  window.game = new Phaser.Game(config);
});
