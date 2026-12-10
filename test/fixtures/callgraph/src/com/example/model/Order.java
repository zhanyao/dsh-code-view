package com.example.model;

import lombok.Data;

/** Lombok-style entity: the accessors are generated, never parsed. */
@Data
public class Order {

  private long amount;

  private boolean active;
}
