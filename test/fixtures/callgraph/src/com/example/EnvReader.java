package com.example;

public class EnvReader {
  Object read(org.springframework.core.env.Environment environment) {
    return environment.getProperty("app.dynamic.key");
  }
}