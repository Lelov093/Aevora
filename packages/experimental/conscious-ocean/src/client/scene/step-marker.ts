/** Camera-facing evidence symbols. Each marker owns its material and texture. */
import * as THREE from 'three'

/** @param symbol - Cursor glyph or recorded fragment order. @returns A camera-facing marker, when a canvas is available. */
export function createStepMarker(symbol: string) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 96
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.fillStyle = '#0a1e2b'
  ctx.strokeStyle = '#a8ffe1'
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.arc(48,48,42,0,Math.PI*2)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = '#e8fbff'
  ctx.font = 'bold 54px sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(symbol,48,49,72)
  const map = new THREE.CanvasTexture(canvas)
  map.colorSpace = THREE.SRGBColorSpace
  const material = new THREE.SpriteMaterial({map,depthTest:false,depthWrite:false})
  material.addEventListener('dispose', () => map.dispose())
  const sprite = new THREE.Sprite(material)
  sprite.scale.setScalar(0.20)
  sprite.renderOrder = 5
  return sprite
}
