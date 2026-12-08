package com.example;

/** Deliberately broken: calls a method that does not exist. */
public class Bad {

  public int broken() {
    return new Ok().missingMethod(1);
  }
}
