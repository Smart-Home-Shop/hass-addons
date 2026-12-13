// SPDX-License-Identifier: GPL-3.0-or-later
// Finds the W5500 wiring on an unknown ESP32-S3 board by reading VERSIONR
// (common register 0x0039, always 0x04) over each candidate SPI pinout.
#include <Arduino.h>
#include <SPI.h>

struct Pins { const char *name; int sck, miso, mosi, cs, rst; };
const Pins candidates[] = {
  {"Waveshare ESP32-S3-ETH",      13, 12, 11, 14,  9},
  {"LilyGO T-ETH-Lite S3",        10, 11, 12,  9, 14},
  {"Waveshare S3-POE-ETH-8DI8DO", 15, 14, 13, 16, 39},
  {"S3 default FSPI",             12, 13, 11, 10, -1},
  {"alt 1",                       18, 19, 23,  5, -1},
  {"alt 2",                        6,  5,  7,  4, -1},
  {"alt 3",                       36, 37, 35, 34, -1},
  {"alt 4",                       21, 47, 48, 45, -1},
  {"alt 5",                       39, 40, 41, 42, -1},
  {"alt 6",                        4,  5,  6,  7, -1},
  {"alt 7",                       41, 40, 39, 42, -1},
  {"alt 8",                       12, 11, 13, 10, -1},
};

uint8_t readVersion(const Pins &p) {
  if (p.rst >= 0) { pinMode(p.rst, OUTPUT); digitalWrite(p.rst, LOW); delay(5); digitalWrite(p.rst, HIGH); delay(60); }
  SPI.begin(p.sck, p.miso, p.mosi, p.cs);
  pinMode(p.cs, OUTPUT); digitalWrite(p.cs, HIGH);
  SPI.beginTransaction(SPISettings(4000000, MSBFIRST, SPI_MODE0));
  digitalWrite(p.cs, LOW);
  SPI.transfer(0x00); SPI.transfer(0x39);   // address
  SPI.transfer(0x00);                       // control: common block, read, VDM
  uint8_t v = SPI.transfer(0x00);
  digitalWrite(p.cs, HIGH);
  SPI.endTransaction();
  SPI.end();
  return v;
}

void setup() {
  Serial.begin(115200);
  delay(1500);
  rgbLedWrite(38, 0, 0, 20);
  Serial.println("\n== W5500 probe ==");
  for (auto &p : candidates) {
    uint8_t v = readVersion(p);
    Serial.printf("%-30s sck %2d miso %2d mosi %2d cs %2d rst %2d -> VERSIONR 0x%02x %s\n",
                  p.name, p.sck, p.miso, p.mosi, p.cs, p.rst, v, v == 0x04 ? "<== FOUND" : "");
    for (int g : {p.sck, p.miso, p.mosi, p.cs, p.rst}) if (g >= 0) pinMode(g, INPUT);
  }
  Serial.println("== done ==");
}

void loop() { delay(1000); }
